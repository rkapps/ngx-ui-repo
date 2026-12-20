import { Component, computed, DestroyRef, effect, inject, signal, type TemplateRef, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { DatePipe, DecimalPipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { TwangButtonComponent, TwangDropdownComponent, type TwangDropdownOption, TwangInputComponent } from 'ngx-twang-ui';
import { forkJoin, map, type Observable, of, switchMap } from 'rxjs';
import {
  type AgentConfig,
  type AgentConfigResponse,
  type AgentConfigVersion,
  AdminConfigService,
  type AvailableAgent,
  type Deliverable,
  EXECUTION_TYPE_LABELS,
  type ExecutionType,
  type LlmConfig,
  type PipelineConfig,
  type PipelineStage,
  type PipelineType,
  type Preset,
  type PresetChoice,
  type ProviderConfig,
  type Schema,
  type ToolDefinition,
} from '../../services/admin-config.service';
import { ORIGIN_LABELS, type Origin, originLabel } from '../../models/origin';
import { UserService } from '../../services/user.service';
import { ADMIN_RIGHT_WIDTH } from '../admin-page/admin-layout';
import { PageBreadcrumbs } from '../breadcrumbs/page-breadcrumbs';
import { MarkdownPipe } from '../chat/markdown.pipe';
import { rememberCurrentAgent } from './config-sections';
import { JsonViewComponent } from '../logs/json-view.component';
import { ThreePanelLayoutComponent } from '../three-panel-layout/three-panel-layout.component';

type ToolSource = 'registry' | 'mcp';

/** Which list of sub-agent references the picker edits; `synthesizer` and `delivery` hold at most one. */
type RefTarget = { kind: 'stage'; index: number } | { kind: 'available' } | { kind: 'synthesizer' } | { kind: 'delivery' };

/** One entry in the left section nav; `depth` 1 = nested under Pipeline (stages, etc.). */
interface NavItem {
  id: string;
  label: string;
  depth: 0 | 1;
  /** Muted tag after the label (e.g. "synthesizer"). */
  tag?: string;
}

const EXECUTION_OPTIONS: TwangDropdownOption[] = (Object.keys(EXECUTION_TYPE_LABELS) as ExecutionType[]).map(value => ({
  value,
  label: EXECUTION_TYPE_LABELS[value],
}));

const SERVER_DEFAULT: TwangDropdownOption = { value: '', label: 'Server default' };

/** A preset as a dropdown option: its id, with the summary as a hint. */
const presetOption = (p: PresetChoice): TwangDropdownOption => ({ value: p.id, label: p.summary ? `${p.id} — ${p.summary}` : p.id });

/** Option list for `value`, keeping an unknown stored value visible rather than silently blank. */
function withCurrent(options: TwangDropdownOption[], value: string | null | undefined): TwangDropdownOption[] {
  return value && !options.some(o => o.value === value) ? [...options, { value, label: `${value} (not configured)` }] : options;
}

/** Copy of `items` with the item at `index` moved by `delta` (clamped). */
function moved<T>(items: T[], index: number, delta: number): T[] {
  const to = Math.max(0, Math.min(items.length - 1, index + delta));
  const next = [...items];
  next.splice(to, 0, ...next.splice(index, 1));
  return next;
}

function blankAgent(): AgentConfig {
  return {
    id: '',
    name: '',
    description: '',
    llm_config: null,
    enabled: true,
    version: null,
    origin: 'client',
    standalone: false,
    execution: 'single_agent',
    system_prompt: '',
    tools: [],
    mcp_tools: [],
    conversation: null,
    pipeline: null,
    response_format_schema_id: null,
  };
}

/** `current` with `changes` merged in; all-unset collapses back to `null` (no override). */
function mergedLlm(current: LlmConfig | null, changes: Partial<LlmConfig>): LlmConfig | null {
  const next: LlmConfig = { llm: null, model: null, preset: null, ...current, ...changes };
  return next.llm || next.model || next.preset ? next : null;
}

const DELIVERABLES: { value: Deliverable; label: string; hint: string }[] = [
  { value: 'pdf', label: 'PDF', hint: 'Synthesize without streaming, then attach a PDF' },
  { value: 'email', label: 'Email', hint: 'As PDF, then email it to the signed-in user' },
];

/**
 * `config` as the editor edits it: a pipeline always has `pipeline`; the older `delivery_agent`
 * becomes `delivery` (with nothing allowed yet) and `pipeline.synthesizer_agent` becomes `synthesizer`.
 */
function normalised(config: AgentConfig): AgentConfig {
  const { delivery_agent: legacy, ...rest } = config as AgentConfig & { delivery_agent?: AvailableAgent | null };
  let next: AgentConfig = legacy && !rest.delivery ? { ...rest, delivery: { agent: legacy, allowed: [] } } : rest;
  if (next.pipeline && 'synthesizer_agent' in next.pipeline) {
    const { synthesizer_agent: oldSynth, ...pipeline } = next.pipeline as PipelineConfig & { synthesizer_agent?: AvailableAgent | null };
    next = { ...next, pipeline: { ...pipeline, synthesizer: pipeline.synthesizer ?? oldSynth ?? null } };
  }
  return next.execution === 'pipeline' && !next.pipeline ? { ...next, pipeline: blankPipeline() } : next;
}

function blankPipeline(): PipelineConfig {
  return { type: 'deterministic', available_agents: [], stages: [] };
}

/** The backend's error message (handlers return plain-text bodies), else `fallback`. */
function errorText(err: unknown, fallback: string): string {
  const body = (err as { error?: unknown })?.error;
  return typeof body === 'string' && body.trim() ? body : fallback;
}


/** The backend runs any `pipeline.type` other than "deterministic" as dynamic. */
const pipelineMode = (p: PipelineConfig | null | undefined): PipelineType => (p?.type === 'deterministic' ? 'deterministic' : 'dynamic');

/**
 * Admin > Config > Agents > New / Edit. One layout for both: the middle shows one section at a time
 * under a row of section tabs, with previous/next at the bottom (the Pipeline tab holds the stage
 * list and the selected stage, or a dynamic pipeline's available agents); the right is version history.
 *
 * New: Create agent → `POST /admin/agents` (v1 draft), then continues in edit mode. Edit: opening
 * creates nothing — it edits the existing draft, or a copy of the live config; the first Save creates
 * the draft (`POST …/versions`) and every Save writes it (`PUT …/versions/{v}`). Edits change a local draft;
 * Save creates a new version (create mode: the agent and its version 1).
 *
 * Built so far: General (identity, markdown description, LLM; type only while creating), System prompt, Tools (registry + MCP),
 * Pipeline (mode, stages, sub-agents from any live agent, available/follow-up). The remaining sections
 * are placeholders/read-only until they're built out, and Save isn't wired to the backend yet.
 */
@Component({
  selector: 'app-agent-editor',
  standalone: true,
  imports: [DatePipe, DecimalPipe, NgTemplateOutlet, RouterLink, FormsModule, JsonViewComponent, LucideAngularModule, MarkdownPipe, ThreePanelLayoutComponent, TwangButtonComponent, TwangDropdownComponent, TwangInputComponent],
  template: `
    @if (loading()) {
      <div class="flex min-h-[50vh] items-center justify-center gap-2 rounded-lg border border-border bg-white p-8 text-sm text-text-muted">
        <lucide-icon name="loader-circle" [size]="16" class="animate-spin" /> Loading agent…
      </div>
    } @else if (loadError()) {
      <div class="flex min-h-[50vh] items-center justify-center rounded-lg border border-border bg-white p-8 text-sm text-red-600">
        {{ loadError() }}
      </div>
    } @else {
      <app-three-panel-layout
        [showLeft]="false"
        rightTitle="Versions"
        [rightWidth]="rightWidth"
        storageKey="admin.config.agent-editor.layout"
        panelMinHeight="min-h-[70vh]"
      >
        <!-- Middle: one section at a time (fixed height, so editors get the room), with
             previous/next at the bottom. flex-none: flex-1 would size to content here. -->
        <div middle class="flex h-[70vh] flex-none flex-col gap-3">
          <!-- Save bar: only while there are unsaved changes -->
          @if (dirty()) {
            <div class="sticky top-0 z-10 flex items-center gap-2 rounded-lg border border-primary-200 bg-primary-50 px-4 py-2 text-sm">
              <lucide-icon name="circle-alert" [size]="16" class="text-primary-600" />
              <span class="flex-1 text-primary-700">
                @if (saveError()) {
                  <span class="text-red-600">{{ saveError() }}</span>
                } @else if (isNew() && !idValid()) {
                  Enter an ID (letters, numbers, - or _) to create the agent.
                } @else {
                  Unsaved changes
                }
              </span>
              <twang-button variant="default" size="sm" label="Discard" [disabled]="saving()" (buttonClick)="discard()" />
              <twang-button
                variant="primary"
                size="sm"
                [label]="isNew() ? 'Create agent' : 'Save draft'"
                [loading]="saving()"
                [disabled]="saving() || (isNew() && !idValid())"
                (buttonClick)="save()"
              />
            </div>
          } @else if (saveError()) {
            <div class="flex shrink-0 items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
              <lucide-icon name="circle-alert" [size]="16" />
              <span class="flex-1">{{ saveError() }}</span>
              <twang-button variant="default" size="xs" icon="x" ariaLabel="Dismiss" (buttonClick)="saveError.set(null)" />
            </div>
          }

          @if (viewing(); as v) {
            <div class="flex shrink-0 items-center gap-2 rounded-lg border border-border bg-surface-muted px-4 py-2 text-sm">
              <lucide-icon name="eye" [size]="16" class="text-text-muted" />
              <span class="flex-1">
                Viewing <span class="font-semibold">v{{ v.version }}</span>{{ v.version === liveVersion() ? ' (live)' : '' }} — read-only.
              </span>
              <twang-button variant="default" size="sm" icon="arrow-left" label="Back to editing" (buttonClick)="backToEditing()" />
            </div>
          }

          <!-- Section tabs -->
          <div class="flex shrink-0 gap-1 overflow-x-auto rounded-lg border border-border bg-white p-1" role="tablist" aria-label="Agent sections">
            @for (item of nav(); track item.id) {
              <button
                type="button"
                role="tab"
                class="shrink-0 rounded-md px-3 py-1.5 text-sm transition-colors"
                [class]="current() === item.id ? 'bg-primary-50 font-medium text-primary-700' : 'text-text-muted hover:bg-surface-muted hover:text-text'"
                [attr.aria-selected]="current() === item.id"
                (click)="goTo(item.id)"
              >{{ item.label }}</button>
            }
          </div>

          <!-- Disabled as a whole while a promoted version is on screen (read-only). -->
          <fieldset class="m-0 flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0" [disabled]="readOnly()">
          <!-- General: identity + LLM stacked (⅓) | description, full column height (⅔) -->
          @if (current() === 'sec-general') {
            <section id="sec-general" class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-white">
              <h2 class="shrink-0 border-b border-border px-4 py-3 text-sm font-semibold text-primary-600">General</h2>
              <div class="grid min-h-0 flex-1 gap-x-8 gap-y-5 overflow-y-auto p-4 md:grid-cols-3">
                <!-- Left: identity, then LLM -->
                <div class="flex flex-col gap-4">
                  <div class="flex flex-col gap-1.5">
                    <label class="text-xs font-medium text-text-muted">ID</label>
                    @if (isNew()) {
                      <twang-input placeholder="e.g. finance-data" [mono]="true" [ngModel]="draft().id" (ngModelChange)="patch({ id: $event })" />
                    } @else {
                      <span class="py-2 font-mono text-sm">{{ draft().id }}</span>
                    }
                  </div>
                  <div class="flex flex-col gap-1.5">
                    <label class="text-xs font-medium text-text-muted">Name</label>
                    <twang-input placeholder="Display name" [ngModel]="draft().name" (ngModelChange)="patch({ name: $event })" />
                  </div>
                  <!-- Type | Enabled + Standalone -->
                  <div class="grid grid-cols-2 gap-4">
                    <div class="flex min-w-0 flex-col gap-1.5">
                      <label class="text-xs font-medium text-text-muted">Type</label>
                      @if (isNew()) {
                        <twang-dropdown [options]="executionOptions" [value]="draft().execution" (valueChange)="setExecution($any($event))" />
                      } @else {
                        <span class="py-2 text-sm">{{ executionLabel(draft().execution) }}</span>
                      }
                    </div>
                    <div class="flex flex-col justify-end gap-2">
                      <label class="flex cursor-pointer items-center gap-2 text-sm">
                        <input type="checkbox" class="accent-primary-600" [checked]="draft().enabled" (change)="patch({ enabled: !draft().enabled })" />
                        Enabled
                      </label>
                      @let pipelineAgent = draft().execution === 'pipeline_agent';
                      <label
                        class="flex items-center gap-2 text-sm"
                        [class]="pipelineAgent ? 'cursor-not-allowed text-text-muted' : 'cursor-pointer'"
                        [title]="pipelineAgent ? 'Pipeline agents only run inside a pipeline, so they cannot be standalone' : 'Appears in the public catalog and can be started directly'"
                      >
                        <input
                          type="checkbox"
                          class="accent-primary-600"
                          [checked]="draft().standalone && !pipelineAgent"
                          [disabled]="pipelineAgent"
                          (change)="patch({ standalone: !draft().standalone })"
                        />
                        Standalone (public)
                      </label>
                    </div>
                  </div>
                  <!-- Origin: same width as Type above -->
                  <div class="grid grid-cols-2 gap-4">
                    <div class="flex min-w-0 flex-col gap-1.5">
                      <label class="text-xs font-medium text-text-muted">Origin</label>
                      @if (isSuperAdmin()) {
                        <twang-dropdown [options]="originOptions" [value]="draft().origin" (valueChange)="patch({ origin: $any($event) })" />
                      } @else {
                        <span class="py-2 text-sm" title="Only a SuperAdmin can change an agent's origin">{{ originLabel(draft().origin) }}</span>
                      }
                    </div>
                  </div>

                  <!-- LLM -->
                  <div class="mt-1 flex flex-col gap-4 border-t border-border pt-4">
                    <span class="text-xs font-semibold uppercase tracking-wider text-text-muted">LLM</span>
                    <div class="flex flex-col gap-1.5">
                      <label class="text-xs font-medium text-text-muted">Provider</label>
                      <twang-dropdown [options]="providerOptions()" [value]="llm().llm ?? ''" (valueChange)="setProvider($event)" />
                    </div>
                    <div class="flex flex-col gap-1.5">
                      <label class="text-xs font-medium text-text-muted">Model</label>
                      <twang-dropdown
                        [options]="modelOptions()"
                        [placeholder]="llm().llm ? 'Select a model' : 'Server default'"
                        [value]="llm().model ?? ''"
                        [disabled]="!llm().llm"
                        (valueChange)="setLlm({ model: $event || null })"
                      />
                    </div>
                    <div class="flex flex-col gap-1.5">
                      <label class="text-xs font-medium text-text-muted">Preset</label>
                      <twang-dropdown [options]="presetOptions()" [value]="llm().preset ?? ''" (valueChange)="setLlm({ preset: $any($event) || null })" />
                    </div>
                    <p class="text-xs text-text-muted">
                      Unset fields fall back to the caller's choice, then the server default.
                      @if (providersError()) {
                        <span class="text-red-600">{{ providersError() }}</span>
                      }
                    </p>
                  </div>
                </div>

                <!-- Right: description (markdown: what the agent does, with examples), full height -->
                <div class="flex min-h-72 flex-col gap-1.5 md:col-span-2">
                  <div class="flex items-center gap-2">
                    <label class="text-xs font-medium text-text-muted">Description</label>
                    <span class="rounded bg-surface-muted px-1.5 py-0.5 text-[10px] uppercase text-text-muted">markdown</span>
                    <span class="ml-auto inline-flex rounded-lg border border-border p-0.5 text-xs font-normal" role="tablist">
                      @for (tab of descriptionTabs; track tab) {
                        <button
                          type="button"
                          role="tab"
                          class="rounded-md px-2.5 py-1 capitalize transition-colors"
                          [class]="descriptionTab() === tab ? 'bg-primary-50 font-medium text-primary-700' : 'text-text-muted hover:text-text'"
                          [attr.aria-selected]="descriptionTab() === tab"
                          (click)="descriptionTab.set(tab)"
                        >{{ tab }}</button>
                      }
                    </span>
                  </div>
                  @if (descriptionTab() === 'write') {
                    <textarea
                      class="w-full flex-1 resize-none rounded-lg border border-border bg-white px-3 py-2 font-mono text-xs leading-relaxed text-text placeholder:text-text-muted outline-none transition-shadow focus:border-primary-400 focus:ring-2 focus:ring-primary-400/20"
                      placeholder="What this agent does, when to use it, and example prompts — markdown supported"
                      [value]="draft().description"
                      (input)="patch({ description: $any($event.target).value })"
                    ></textarea>
                  } @else if (draft().description.trim()) {
                    <div class="prose prose-sm max-w-none flex-1 overflow-y-auto rounded-lg border border-border px-4 py-3" [innerHTML]="draft().description | markdown"></div>
                  } @else {
                    <p class="flex-1 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-text-muted">Nothing to preview yet.</p>
                  }
                </div>
              </div>
            </section>
          }

          <!-- System prompt (all types — a pipeline's own agent uses it too, e.g. the dynamic orchestrator) -->
          @if (current() === 'sec-prompt') {
            <section id="sec-prompt" class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-white">
              <h2 class="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold text-primary-600">
                System prompt
                <span class="ml-auto text-xs font-normal tabular-nums text-text-muted">
                  {{ draft().system_prompt.length | number }} chars · ~{{ promptTokens() | number }} tokens
                </span>
              </h2>
              <div class="flex min-h-0 flex-1 flex-col p-4">
                <textarea
                  class="min-h-48 w-full flex-1 resize-none rounded-lg border border-border bg-white px-3 py-2 font-mono text-xs leading-relaxed text-text placeholder:text-text-muted outline-none transition-shadow focus:border-primary-400 focus:ring-2 focus:ring-primary-400/20"
                  placeholder="Instructions injected before every conversation"
                  spellcheck="false"
                  [value]="draft().system_prompt"
                  (input)="patch({ system_prompt: $any($event.target).value })"
                ></textarea>
              </div>
            </section>
          }

          @if (isPipeline()) {
            <!-- Pipeline: settings + stage list (top), selected stage / available agents (bottom) -->
            @if (current() === 'sec-pipeline') {
              <section id="sec-pipeline" class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-white">
                <h2 class="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-sm font-semibold text-primary-600">
                  Pipeline
                  <span class="ml-auto inline-flex rounded-lg border border-border p-0.5 text-xs font-normal" role="radiogroup" aria-label="Pipeline mode">
                    @for (m of pipelineModes; track m.value) {
                      <button
                        type="button"
                        role="radio"
                        class="rounded-md px-2.5 py-1 transition-colors"
                        [class]="mode() === m.value ? 'bg-primary-50 font-medium text-primary-700' : 'text-text-muted hover:text-text'"
                        [attr.aria-checked]="mode() === m.value"
                        (click)="setMode(m.value)"
                      >{{ m.label }}</button>
                    }
                  </span>
                </h2>

                <!-- Left: delivery, stages (or available agents), synthesizer. Right: agents for the selected one. -->
                <div class="grid min-h-0 flex-1 gap-4 p-4 md:grid-cols-3">
                  <div class="flex min-h-0 flex-col gap-3 overflow-y-auto md:col-span-2">
                    @if (hasOutputAgents()) {
                      <ng-container
                        *ngTemplateOutlet="slotCard; context: { $implicit: { kind: 'delivery' }, label: 'Delivery agent', hint: 'Decides how each turn is delivered (screen, PDF). Runs once per turn, before the first stage or decision.' }"
                      />
                    }

                    @if (mode() === 'deterministic') {
                      <div class="flex shrink-0 flex-col rounded-lg border border-border bg-white">
                        <div class="flex cursor-pointer items-center gap-2 bg-gray-50 px-3 py-1.5" [class.border-b]="!isCollapsed('stages')" [class.border-border]="!isCollapsed('stages')" (click)="toggleCollapsed('stages')">
                          <lucide-icon [name]="isCollapsed('stages') ? 'chevron-right' : 'chevron-down'" [size]="14" class="shrink-0 text-text-muted" />
                          <span class="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Stages · {{ pipeline()!.stages.length }} · run in order</span>
                          <twang-button class="ml-auto" variant="primarySoft" size="xs" icon="plus" label="Add stage" (click)="$event.stopPropagation()" (buttonClick)="addStage()" />
                        </div>
                        @if (!isCollapsed('stages')) {
                        <ol class="flex flex-col">
                          @for (stage of pipeline()!.stages; track $index; let i = $index; let first = $first; let last = $last) {
                            @let selected = isTarget({ kind: 'stage', index: i });
                            <li class="border-b border-border last:border-b-0">
                              <div class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-surface-muted" (click)="selectStage(i)">
                                <span class="w-5 shrink-0 text-right tabular-nums text-text-muted">{{ i + 1 }}.</span>
                                <span class="min-w-0 flex-1 truncate" [class.font-semibold]="selected" [class.font-medium]="!selected">{{ stage.name || 'Untitled' }}</span>
                                @if (stage.parallel) {
                                  <span class="rounded bg-surface-muted px-1.5 py-0.5 text-[10px] uppercase text-text-muted">parallel</span>
                                }
                                <span class="shrink-0 text-xs text-text-muted">{{ stage.sub_agents.length }} agent{{ stage.sub_agents.length === 1 ? '' : 's' }}</span>
                                <span class="flex shrink-0 gap-1" (click)="$event.stopPropagation()">
                                  <twang-button variant="default" size="xs" icon="chevron-up" ariaLabel="Move stage up" [disabled]="first" (buttonClick)="moveStage(i, -1)" />
                                  <twang-button variant="default" size="xs" icon="chevron-down" ariaLabel="Move stage down" [disabled]="last" (buttonClick)="moveStage(i, 1)" />
                                  <twang-button variant="default" size="xs" icon="trash-2" ariaLabel="Remove stage" (buttonClick)="removeStage(i)" />
                                </span>
                              </div>
                              <!-- The open stage stays open while delivery / synthesizer is the target. -->
                              @if (i === stageIndex()) {
                                <div class="contents" (click)="selectStage(i)">
                                <div class="flex flex-wrap items-end gap-4 border-t border-border px-4 py-2 pl-10">
                                  <div class="flex w-56 flex-col gap-1">
                                    <label class="text-[11px] font-medium text-text-muted">Name</label>
                                    <twang-input placeholder="e.g. fetch-data" [ngModel]="stage.name" (ngModelChange)="updateStage(i, { name: $event })" />
                                  </div>
                                  <label class="flex cursor-pointer items-center gap-2 pb-2 text-sm" title="Run this stage's sub-agents concurrently instead of one after another">
                                    <input type="checkbox" class="accent-primary-600" [checked]="stage.parallel" (change)="updateStage(i, { parallel: !stage.parallel })" />
                                    Run sub-agents in parallel
                                  </label>
                                </div>
                                <div class="border-t border-border">
                                  <ng-container *ngTemplateOutlet="refList; context: { $implicit: { kind: 'stage', index: i } }" />
                                </div>
                                </div>
                              }
                            </li>
                          } @empty {
                            <li class="px-3 py-2 text-sm text-text-muted">No stages yet — add one, then pick its sub-agents on the right.</li>
                          }
                        </ol>
                        }
                      </div>
                    } @else {
                      <ng-container
                        *ngTemplateOutlet="slotCard; context: { $implicit: { kind: 'available' }, label: 'Available to the orchestrator', hint: null }"
                      />
                    }

                    @if (hasOutputAgents()) {
                      <ng-container
                        *ngTemplateOutlet="slotCard; context: { $implicit: { kind: 'synthesizer' }, label: 'Synthesizer agent', hint: 'Produces the final output from the collected outputs. None returns them merged as-is.' }"
                      />
                    }
                  </div>

                  <!-- Agents to pick from, for the selected delivery / stage / synthesizer -->
                  <div class="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border">
                    <div class="shrink-0 truncate border-b border-border bg-gray-50 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                      Agents · {{ targetLabel() }}
                    </div>
                    @if (activeTarget(); as target) {
                      <ul class="min-h-0 flex-1 overflow-y-auto">
                        @for (c of choicesFor(target); track c.id) {
                          <li class="[&:last-child>label]:border-b-0">
                            <label class="flex cursor-pointer items-center gap-3 border-b border-border px-4 py-2 hover:bg-surface-muted">
                              <input type="checkbox" class="accent-primary-600" [checked]="hasRef(target, c.id)" (change)="toggleRef(target, c.id)" />
                              <div class="min-w-0 flex-1">
                                <div class="truncate text-sm" [class.font-semibold]="hasRef(target, c.id)">{{ c.name || c.id }}</div>
                                <div class="truncate font-mono text-[11px] text-text-muted">{{ c.id }}</div>
                              </div>
                              @if (c.execution !== 'pipeline_agent') {
                                <span class="shrink-0 rounded bg-primary-50 px-1.5 py-0.5 text-[10px] uppercase text-primary-700">{{ executionLabel(c.execution) }}</span>
                              }
                              @if (c.draftOnly) {
                                <span class="shrink-0 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] uppercase text-amber-700" title="Not promoted yet — has no live version">draft</span>
                              }
                              @if (!c.enabled) {
                                <span class="shrink-0 rounded bg-surface-muted px-1.5 py-0.5 text-[10px] uppercase text-text-muted">disabled</span>
                              }
                            </label>
                          </li>
                        } @empty {
                          <li class="px-4 py-3 text-sm text-text-muted">{{ agentsLoaded() ? 'No other agents yet — create one first.' : 'Loading agents…' }}</li>
                        }
                      </ul>
                    } @else {
                      <p class="px-4 py-3 text-sm text-text-muted">Add a stage to pick its agents.</p>
                    }
                  </div>
                </div>
              </section>
            }
          }
          <!-- Tools: standard and pipeline agents, and dynamic pipelines (the orchestrator's own tools) -->
          @if (hasTools()) {
            @if (current() === 'sec-tools') {
            <section id="sec-tools" class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-white">
              <h2 class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm font-semibold text-primary-600">
                Tools
                <span class="rounded-full bg-primary-50 px-2 py-0.5 text-xs font-medium text-primary-700">{{ draft().tools.length + draft().mcp_tools.length }} selected</span>
                <!-- Custom Tools | MCP Tools: which source the list shows -->
                <div class="ml-2 flex rounded-md border border-border p-0.5 font-normal" role="tablist" aria-label="Tool source">
                  @for (group of toolGroups(); track group.source) {
                    <button
                      type="button"
                      role="tab"
                      class="flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors"
                      [class]="toolTab() === group.source ? 'bg-primary-600 text-white' : 'text-text-muted hover:bg-surface-muted hover:text-text'"
                      [attr.aria-selected]="toolTab() === group.source"
                      (click)="selectToolTab(group.source)"
                    >
                      {{ group.label }} Tools
                      <span class="tabular-nums" [class]="toolTab() === group.source ? 'text-white/80' : 'text-text-muted'">{{ group.selectedCount }}</span>
                    </button>
                  }
                </div>
                <div class="ml-auto w-56 font-normal">
                  <twang-input placeholder="Filter tools…" [ngModel]="toolFilter()" (ngModelChange)="toolFilter.set($event)" />
                </div>
              </h2>
              <div class="grid min-h-0 flex-1 gap-3 p-3 md:grid-cols-3">
                <!-- Checklist: names only, for the source picked above -->
                <ul class="min-h-0 overflow-y-auto rounded-md border border-border">
                  @if (activeToolGroup(); as group) {
                    <li class="sticky top-0 z-[1] flex items-center gap-2 border-b border-border bg-gray-50 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                      {{ group.label }} Tools
                      <span class="font-normal normal-case tracking-normal">{{ group.selectedCount }} selected · {{ group.rows.length }} shown</span>
                    </li>
                    @if (group.error) {
                      <li class="px-4 py-2 text-sm text-red-600">{{ group.error }}</li>
                    }
                    @for (tool of group.rows; track tool.key) {
                      <li
                        class="flex cursor-pointer items-center gap-3 border-b border-border px-4 py-2 hover:bg-surface-muted"
                        [class.bg-primary-50]="focusedTool() === tool.key"
                        (click)="focusedTool.set(tool.key)"
                      >
                        <input
                          type="checkbox"
                          class="accent-primary-600"
                          [checked]="tool.selected"
                          [attr.aria-label]="'Give the agent ' + tool.name"
                          (click)="$event.stopPropagation()"
                          (change)="toggleTool(group.source, tool.name)"
                        />
                        <span class="min-w-0 flex-1 truncate font-mono text-xs" [class.font-semibold]="tool.selected">{{ tool.name }}</span>
                        @if (!tool.def && group.loaded) {
                          <span class="shrink-0 rounded bg-red-50 px-1.5 py-0.5 text-[10px] uppercase text-red-700" [title]="'Not offered by ' + group.label">missing</span>
                        }
                      </li>
                    } @empty {
                      <li class="px-4 py-2 text-sm text-text-muted">{{ group.loaded ? 'No tools match.' : 'Loading…' }}</li>
                    }
                  }
                </ul>

                <!-- Focused tool: description (as tall as its text, up to a cap) above parameters (the rest) -->
                <div class="flex min-h-0 flex-col overflow-hidden rounded-md border border-border md:col-span-2">
                  @if (focusedDef(); as def) {
                    <div class="flex max-h-[40%] shrink-0 flex-col gap-2 border-b border-border p-4 text-sm">
                      <span class="flex shrink-0 items-center gap-2 font-mono text-sm font-semibold">
                        {{ def.name }}
                        <span class="rounded bg-surface-muted px-1.5 py-0.5 font-sans text-[10px] font-normal uppercase text-text-muted">{{ focusedSource() === 'mcp' ? 'MCP' : 'Custom' }}</span>
                      </span>
                      <p class="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap text-text-muted">{{ def.description || 'No description.' }}</p>
                    </div>
                    <div class="flex min-h-0 flex-1 flex-col p-4">
                      <app-json-view title="Parameters" [value]="def.parameters" emptyText="No parameters." [fill]="true" />
                    </div>
                  } @else {
                    <p class="p-4 text-sm text-text-muted">Select a tool to see its description and parameters.</p>
                  }
                </div>
              </div>
            </section>
          }
          }

          <!-- Response format -->
          @if (current() === 'sec-response') {
            <section id="sec-response" class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-white">
              <h2 class="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold text-primary-600">
                Response format
                <span class="ml-auto text-xs font-normal text-text-muted">
                  {{ draft().response_format_schema_id ? 'JSON schema' : 'None — free-form text' }}
                </span>
              </h2>
              <div class="flex min-h-0 flex-1 flex-col gap-3 p-4">
                <div class="flex max-w-xl flex-col gap-1.5">
                  <label class="text-xs font-medium text-text-muted">Schema</label>
                  <twang-dropdown
                    [options]="schemaOptions()"
                    [value]="draft().response_format_schema_id ?? ''"
                    (valueChange)="patch({ response_format_schema_id: $any($event) || null })"
                  />
                </div>
                <!-- The chosen schema's document, from Platform › Schemas (read-only). -->
                @if (draft().response_format_schema_id; as schemaId) {
                  @if (schemaDocument(); as doc) {
                    <pre class="min-h-48 flex-1 overflow-auto rounded-lg border border-border bg-surface-muted p-3 font-mono text-xs leading-relaxed">{{ doc }}</pre>
                  } @else if (schemasLoaded()) {
                    <p class="text-xs text-red-600">Schema "{{ schemaId }}" was not found — pick another, or None for free-form text.</p>
                  }
                } @else {
                  <p class="text-xs text-text-muted">The agent replies in free-form text. Pick a schema to make it reply in that JSON structure.</p>
                }
              </div>
            </section>
          }

          </fieldset>

          <!-- Step through sections -->
          <div class="flex shrink-0 items-center justify-end gap-2">
            <span class="mr-1 text-xs tabular-nums text-text-muted">{{ index() + 1 }} / {{ nav().length }}</span>
            <twang-button
              variant="default"
              size="sm"
              icon="chevron-left"
              label="Prev"
              [title]="prev() ? 'Previous: ' + prev()!.label : ''"
              [disabled]="!prev()"
              (buttonClick)="goTo(prev()!.id)"
            />
            <twang-button
              variant="primarySoft"
              size="sm"
              icon="chevron-right"
              label="Next"
              [title]="next() ? 'Next: ' + next()!.label : ''"
              [disabled]="!next()"
              (buttonClick)="goTo(next()!.id)"
            />
          </div>
        </div>

        <!-- Right: versions -->
        <div right class="flex flex-col gap-2 p-4 text-sm">
          @if (isNew()) {
            <p class="text-text-muted">Creating the agent saves it as version 1 (draft). It goes live once promoted.</p>
          } @else {
            @for (v of versionsNewestFirst(); track v.id) {
              <button
                type="button"
                class="w-full rounded-md border px-3 py-2 text-left transition-colors hover:border-primary-300"
                [class]="isShown(v) ? 'border-primary-300 bg-primary-50' : 'border-border'"
                [title]="v.status === 'Draft' ? 'Edit this draft' : 'View v' + v.version + ' (read-only)'"
                (click)="openVersion(v)"
              >
                <div class="flex items-center gap-2">
                  <span class="font-semibold tabular-nums">v{{ v.version }}</span>
                  @if (v.status === 'Draft') {
                    <span class="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] uppercase text-amber-700">draft</span>
                  } @else if (v.version === liveVersion()) {
                    <span class="rounded bg-green-50 px-1.5 py-0.5 text-[10px] uppercase text-green-700">live</span>
                  }
                  @if (isShown(v)) {
                    <span class="ml-auto text-[10px] uppercase text-primary-700">{{ v.status === 'Draft' ? 'editing' : 'viewing' }}</span>
                  }
                </div>
                <div class="mt-0.5 truncate text-xs text-text-muted">{{ v.created_by_email || v.created_by }} · {{ v.created_at | date: 'MMM d, HH:mm' }}</div>
                @if (v.note) {
                  <div class="mt-1 text-xs">{{ v.note }}</div>
                }
              </button>
            } @empty {
              <p class="text-text-muted">No versions yet.</p>
            }
          }
        </div>
      </app-three-panel-layout>
    }

    <!-- Selected sub-agents of a target (stage, available, delivery, synthesizer), with per-reference overrides. -->
    <ng-template #refList let-target>
      <ol>
        @for (ref of refs(target); track ref.id; let j = $index; let first = $first; let last = $last) {
          <li class="border-b border-border last:border-b-0">
            <div class="flex items-center gap-2 px-4 py-2">
              <span class="w-5 shrink-0 text-right text-xs tabular-nums text-text-muted">{{ j + 1 }}.</span>
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm">{{ agentName(ref.id) }}</div>
                <div class="truncate font-mono text-[11px] text-text-muted">{{ ref.id }}</div>
              </div>
              @if (refIssue(ref.id); as issue) {
                <span class="shrink-0 rounded px-1.5 py-0.5 text-[10px] uppercase" [class]="issue.cls" [title]="issue.title">{{ issue.label }}</span>
              }
              @if (ref.llm_config) {
                <span class="shrink-0 rounded bg-primary-50 px-1.5 py-0.5 text-[10px] uppercase text-primary-700" title="Overrides the sub-agent's LLM settings">llm</span>
              }
              @if (ref.relay_tool_output && !isSingle(target)) {
                <span class="shrink-0 rounded bg-primary-50 px-1.5 py-0.5 text-[10px] uppercase text-primary-700" title="Returns tool output as-is">relay</span>
              }
              <twang-button
                [variant]="isRefOpen(target, ref.id) ? 'primary' : 'default'"
                size="xs"
                icon="sliders-horizontal"
                ariaLabel="Settings"
                (buttonClick)="toggleRefSettings(target, ref.id)"
              />
              <twang-button variant="default" size="xs" icon="chevron-up" ariaLabel="Move up" [disabled]="first" (buttonClick)="moveRef(target, j, -1)" />
              <twang-button variant="default" size="xs" icon="chevron-down" ariaLabel="Move down" [disabled]="last" (buttonClick)="moveRef(target, j, 1)" />
              <twang-button variant="default" size="xs" icon="x" ariaLabel="Remove" (buttonClick)="toggleRef(target, ref.id)" />
            </div>
            <!-- Per-reference overrides: LLM (over the sub-agent's own, then the conversation's) and relay -->
            @if (isRefOpen(target, ref.id)) {
              @let refLlm = ref.llm_config ?? noLlm;
              <div class="flex flex-col gap-3 border-t border-border px-4 py-3 pl-11">
                <div class="grid gap-3 sm:grid-cols-3">
                  <div class="flex min-w-0 flex-col gap-1">
                    <label class="text-[11px] font-medium text-text-muted">Provider</label>
                    <twang-dropdown [options]="providerOptionsFor(refLlm.llm, 'Agent default')" [value]="refLlm.llm ?? ''" (valueChange)="setRefProvider(target, j, $event)" />
                  </div>
                  <div class="flex min-w-0 flex-col gap-1">
                    <label class="text-[11px] font-medium text-text-muted">Model</label>
                    <twang-dropdown
                      [options]="modelOptionsFor(refLlm)"
                      [placeholder]="refLlm.llm ? 'Select a model' : 'Agent default'"
                      [value]="refLlm.model ?? ''"
                      [disabled]="!refLlm.llm"
                      (valueChange)="setRefLlm(target, j, { model: $event || null })"
                    />
                  </div>
                  <div class="flex min-w-0 flex-col gap-1">
                    <label class="text-[11px] font-medium text-text-muted">Preset</label>
                    <twang-dropdown [options]="refPresetOptions(refLlm.preset)" [value]="refLlm.preset ?? ''" (valueChange)="setRefLlm(target, j, { preset: $any($event) || null })" />
                  </div>
                </div>
                @if (!isSingle(target) && (canRelay(ref.id) || ref.relay_tool_output)) {
                  <label class="flex cursor-pointer items-center gap-2 text-sm" title="Return the sub-agent's tool output as its response, without a final LLM pass">
                    <input type="checkbox" class="accent-primary-600" [checked]="!!ref.relay_tool_output" (change)="updateRef(target, j, { relay_tool_output: ref.relay_tool_output ? null : true })" />
                    Relay tool output
                    @if (!canRelay(ref.id)) {
                      <span class="text-xs text-amber-700">(only applies to pipeline agents)</span>
                    }
                  </label>
                }
                <p class="text-xs text-text-muted">Unset LLM fields fall back to the sub-agent's own settings, then the conversation's.</p>
              </div>
            }
          </li>
        } @empty {
          <li class="px-4 py-3 text-sm text-text-muted">{{ isSingle(target) ? 'None — pick an agent on the right.' : 'None yet — pick agents on the right.' }}</li>
        }
      </ol>
    </ng-template>

    <!-- A titled card around one target's selection; clicking it makes it the target the agents list edits. -->
    <ng-template #slotCard let-target let-label="label" let-hint="hint">
      @let key = target.kind;
      <div class="flex shrink-0 flex-col rounded-lg border bg-white" [class]="isTarget(target) ? 'border-primary-300' : 'border-border'" (click)="selectTarget(target)">
        <div class="flex cursor-pointer items-start gap-2 bg-gray-50 px-3 py-1.5" [class.border-b]="!isCollapsed(key)" [class.border-border]="!isCollapsed(key)" (click)="toggleCollapsed(key)">
          <lucide-icon [name]="isCollapsed(key) ? 'chevron-right' : 'chevron-down'" [size]="14" class="mt-0.5 shrink-0 text-text-muted" />
          <div class="min-w-0 flex-1">
            <span class="text-[11px] font-semibold uppercase tracking-wider text-text-muted">{{ label }} · {{ refs(target).length }}</span>
            @if (hint && !isCollapsed(key)) {
              <p class="text-xs text-text-muted">{{ hint }}</p>
            }
          </div>
        </div>
        @if (!isCollapsed(key)) {
          <ng-container *ngTemplateOutlet="refList; context: { $implicit: target }" />
          @if (key === 'delivery' && draft().delivery) {
            <div class="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border px-4 py-2 text-sm">
              <span class="text-[11px] font-medium text-text-muted">Allowed beyond the screen</span>
              @for (d of deliverables; track d.value) {
                <label class="flex cursor-pointer items-center gap-2" [title]="d.hint">
                  <input type="checkbox" class="accent-primary-600" [checked]="isAllowed(d.value)" (change)="toggleAllowed(d.value)" />
                  {{ d.label }}
                </label>
              }
              @if (!draft().delivery!.allowed.length) {
                <span class="text-xs text-amber-700">Nothing allowed — every turn stays on screen.</span>
              }
            </div>
          }
        }
      </div>
    </ng-template>

    <!-- Rendered on the right of the admin header via PageBreadcrumbs.actions. -->
    <ng-template #headerActions>
      @if (!isNew() && !confirmDiscard()) {
        <twang-button
          variant="default"
          size="sm"
          icon="flask-conical"
          label="Test agent"
          [title]="dirty() ? 'Tests use the saved draft — save first to include your changes' : 'Chat with this agent (draft or live)'"
          [routerLink]="['/admin', 'config', 'agents', agentId(), 'edit', 'test']"
        />
      }
      @if (draftVersion(); as d) {
        @if (confirmDiscard()) {
          <span class="text-xs text-text-muted">
            {{ hasLive() ? 'Discard draft v' + d.version + '? Unsaved and saved draft changes are lost.' : 'Discard v' + d.version + '? This agent was never promoted, so it will be deleted.' }}
          </span>
          <twang-button variant="default" size="sm" label="Cancel" [disabled]="busy()" (buttonClick)="confirmDiscard.set(false)" />
          <twang-button variant="destructive" size="sm" label="Discard" [loading]="busy()" [disabled]="busy()" (buttonClick)="discardDraft()" />
        } @else {
          <twang-button
            variant="default"
            size="sm"
            icon="trash-2"
            label="Discard draft"
            [disabled]="busy() || readOnly()"
            (buttonClick)="confirmDiscard.set(true)"
          />
          <twang-button
            variant="primary"
            size="sm"
            icon="rocket"
            label="Promote"
            [title]="dirty() ? 'Save the draft first' : 'Make v' + d.version + ' the live version'"
            [loading]="busy()"
            [disabled]="busy() || dirty() || readOnly()"
            (buttonClick)="promoteDraft()"
          />
        }
      }
    </ng-template>
  `,
})
export class AgentEditorComponent {
  private readonly configService = inject(AdminConfigService);
  private readonly breadcrumbs = inject(PageBreadcrumbs);
  private readonly route = inject(ActivatedRoute);
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly rightWidth = ADMIN_RIGHT_WIDTH;
  protected readonly executionOptions = EXECUTION_OPTIONS;
  protected readonly executionLabel = (e: ExecutionType) => EXECUTION_TYPE_LABELS[e] ?? e;

  // ── Origin: SuperAdmins choose system/client; everyone else gets client (new) or read-only ──
  protected readonly isSuperAdmin = this.userService.isSuperAdmin;
  protected readonly originOptions: TwangDropdownOption[] = (Object.keys(ORIGIN_LABELS) as Origin[]).map(value => ({
    value,
    label: ORIGIN_LABELS[value],
  }));
  protected readonly originLabel = originLabel;

  /** Agent id from `:id`; null on the `new` route. */
  protected readonly agentId = toSignal(this.route.paramMap.pipe(map(p => p.get('id'))), { requireSync: true });
  protected readonly isNew = computed(() => !this.agentId());

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);

  // ── Versions / saving ──
  /** The draft version being edited (edit mode). */
  protected readonly draftVersion = signal<AgentConfigVersion | null>(null);
  /** Live version number of the agent being edited (null for never-versioned / draft-only agents). */
  private readonly liveVersion$ = signal<number | null>(null);
  private readonly versions = signal<AgentConfigVersion[]>([]);
  protected readonly versionsNewestFirst = computed(() => [...this.versions()].sort((a, b) => b.version - a.version));
  /** The newest promoted version — what's live. */
  protected readonly liveVersion = computed(
    () => this.versionsNewestFirst().find(v => v.status === 'Promoted')?.version ?? null,
  );
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  /** Create mode: the only check before the backend's — a usable, URL-safe id. */
  protected readonly idValid = computed(() => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(this.draft().id.trim()));

  /** Last saved state (blank for a new agent) and the working copy being edited. */
  private readonly original = signal<AgentConfig>(blankAgent());
  protected readonly draft = signal<AgentConfig>(blankAgent());
  protected readonly dirty = computed(() => !this.viewing() && JSON.stringify(this.draft()) !== JSON.stringify(this.original()));

  // ── Viewing a promoted version (read-only) ──
  /** A promoted version opened from the versions panel; null while editing. */
  protected readonly viewing = signal<AgentConfigVersion | null>(null);
  /** The working copy, kept aside while a promoted version is on screen. */
  private stashedDraft: AgentConfig | null = null;
  /** True for promoted versions — only the draft (or the live copy you're editing) can change. */
  protected readonly readOnly = computed(() => !!this.viewing());
  /** Whether the agent has ever been promoted (so discarding its draft leaves it in place). */
  protected readonly hasLive = computed(() => {
    const id = this.agentId();
    return this.agentList().some(a => a.config.id === id && a.status !== 'draft');
  });
  protected readonly confirmDiscard = signal(false);
  protected readonly busy = signal(false);
  /** Discard draft / Promote, shown on the right of the admin header. */
  private readonly headerActions = viewChild<TemplateRef<unknown>>('headerActions');

  protected readonly isPipeline = computed(() => this.draft().execution === 'pipeline');
  /** Synthesizer and delivery agents only apply to standalone pipelines. */
  /** Tools apply to every agent except a deterministic pipeline (a dynamic pipeline's orchestrator can use them). */
  protected readonly hasTools = computed(() => !this.isPipeline() || this.mode() === 'dynamic');
  protected readonly hasOutputAgents = computed(() => this.isPipeline() && this.draft().standalone);

  /** The delivery / stage / available / synthesizer list the agents column edits; null picks the default. */
  private readonly chosenTarget = signal<RefTarget | null>(null);
  /** The chosen target while it still exists, else the selected stage (or the orchestrator's agents). */
  protected readonly activeTarget = computed<RefTarget | null>(() => {
    const t = this.chosenTarget();
    if (t && (t.kind === 'available' ? this.mode() === 'dynamic' : t.kind === 'stage' ? false : this.hasOutputAgents())) return t;
    if (this.mode() === 'dynamic') return { kind: 'available' };
    return this.pipeline()?.stages.length ? { kind: 'stage', index: this.stageIndex() } : null;
  });
  protected readonly targetLabel = computed(() => {
    const t = this.activeTarget();
    if (!t) return 'no stage';
    if (t.kind === 'stage') return `Stage ${t.index + 1}${this.pipeline()?.stages[t.index]?.name ? ' — ' + this.pipeline()!.stages[t.index].name : ''}`;
    return { available: 'Available to the orchestrator', delivery: 'Delivery agent', synthesizer: 'Synthesizer agent' }[t.kind];
  });
  protected readonly mode = computed(() => pipelineMode(this.draft().pipeline));

  protected readonly activeSection = signal('sec-general');
  /** The section on screen — the selected one, or the first if it no longer exists (e.g. type changed). */
  protected readonly current = computed(() => {
    const items = this.nav();
    return items.some(n => n.id === this.activeSection()) ? this.activeSection() : items[0].id;
  });
  protected readonly index = computed(() => this.nav().findIndex(n => n.id === this.current()));
  protected readonly prev = computed<NavItem | null>(() => this.nav()[this.index() - 1] ?? null);
  protected readonly next = computed<NavItem | null>(() => this.nav()[this.index() + 1] ?? null);

  // ── LLM ──
  private readonly providers = signal<ProviderConfig[]>([]);
  protected readonly providersError = signal<string | null>(null);
  /** The draft's LLM settings, with nulls for anything unset. */
  protected readonly llm = computed<LlmConfig>(() => this.draft().llm_config ?? { llm: null, model: null, preset: null });

  protected readonly providerOptions = computed<TwangDropdownOption[]>(() => this.providerOptionsFor(this.llm().llm));
  protected readonly modelOptions = computed<TwangDropdownOption[]>(() => this.modelOptionsFor(this.llm()));

  /** Enabled LLM presets (`/admin/llm_presets`). */
  private readonly presetChoices = signal<PresetChoice[]>([]);
  private readonly presetChoiceOptions = computed(() => this.presetChoices().map(presetOption));
  protected readonly presetOptions = computed<TwangDropdownOption[]>(() =>
    withCurrent([SERVER_DEFAULT, ...this.presetChoiceOptions()], this.llm().preset),
  );
  /** Sub-agent references: unset means the sub-agent's own preset, not the server's. */
  protected refPresetOptions(current: Preset | null | undefined): TwangDropdownOption[] {
    return withCurrent([{ value: '', label: 'Agent default' }, ...this.presetChoiceOptions()], current);
  }
  protected readonly noLlm: LlmConfig = { llm: null, model: null, preset: null };

  /** Enabled providers only, plus `current` if it has since been disabled. */
  protected providerOptionsFor(current: string | null, unsetLabel = SERVER_DEFAULT.label): TwangDropdownOption[] {
    return withCurrent(
      [
        { value: '', label: unsetLabel },
        ...this.providers()
          .filter(p => p.enabled || p.id === current)
          .sort((a, b) => a.llm.localeCompare(b.llm))
          .map(p => ({ value: p.id, label: p.enabled ? p.llm : `${p.llm} (disabled)` })),
      ],
      current,
    );
  }

  /**
   * The provider's enabled models, default (marked `*`) first — plus the current model if it has
   * since been disabled.
   */
  protected modelOptionsFor(llm: LlmConfig): TwangDropdownOption[] {
    const provider = this.providers().find(p => p.id === llm.llm);
    const rank = (id: string, enabled: boolean) => (id === provider?.default_model ? 0 : enabled ? 1 : 2);
    const models = (provider?.models ?? [])
      .filter(m => m.enabled || m.id === llm.model)
      .sort((a, b) => rank(a.id, a.enabled) - rank(b.id, b.enabled) || a.id.localeCompare(b.id));
    return withCurrent(
      models.map(m => ({
        value: m.id,
        label: m.id + (m.id === provider?.default_model ? ' *' : '') + (m.enabled ? '' : ' (disabled)'),
      })),
      llm.model,
    );
  }

  // ── Description ──
  protected readonly descriptionTabs = ['write', 'preview'] as const;
  protected readonly descriptionTab = signal<'write' | 'preview'>('write');

  // ── Tools ──
  // Two sources: the tool registry (stored in `tools`) and MCP servers (stored in `mcp_tools`).
  private readonly toolSources = {
    registry: { label: 'Custom', field: 'tools', defs: signal<ToolDefinition[]>([]), loaded: signal(false), error: signal<string | null>(null) },
    mcp: { label: 'MCP', field: 'mcp_tools', defs: signal<ToolDefinition[]>([]), loaded: signal(false), error: signal<string | null>(null) },
  } as const;
  protected readonly toolFilter = signal('');
  /** Which source the checklist shows: Custom Tools (the registry) or MCP Tools. */
  protected readonly toolTab = signal<ToolSource>('registry');
  /** `source:name` of the tool whose description/schema shows on the right. */
  protected readonly focusedTool = signal<string | null>(null);

  /**
   * Per source: offered tools plus any selected ones that aren't offered (so they can be
   * unticked), filtered by name/description, alphabetical.
   */
  protected readonly toolGroups = computed(() => {
    const q = this.toolFilter().trim().toLowerCase();
    return (Object.keys(this.toolSources) as ToolSource[]).map(source => {
      const src = this.toolSources[source];
      const selected = new Set(this.draft()[src.field]);
      const byName = new Map(src.defs().map(t => [t.name, t]));
      const rows = [...new Set([...byName.keys(), ...selected])]
        .map(name => ({ key: `${source}:${name}`, name, def: byName.get(name) ?? null, selected: selected.has(name) }))
        .filter(r => !q || r.name.toLowerCase().includes(q) || r.def?.description.toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { source, label: src.label, rows, selectedCount: selected.size, loaded: src.loaded(), error: src.error() };
    });
  });

  protected readonly activeToolGroup = computed(() => this.toolGroups().find(g => g.source === this.toolTab()) ?? null);

  /** Switches the list's source; drops the focused tool if it belongs to the other one. */
  protected selectToolTab(source: ToolSource): void {
    this.toolTab.set(source);
    if (this.focusedSource() !== source) this.focusedTool.set(null);
  }

  protected readonly focusedSource = computed(() => (this.focusedTool()?.split(':')[0] ?? null) as ToolSource | null);
  protected readonly focusedDef = computed(() => {
    const key = this.focusedTool();
    const source = this.focusedSource();
    if (!key || !source) return null;
    const name = key.slice(source.length + 1);
    return this.toolSources[source].defs().find(t => t.name === name) ?? null;
  });

  // ── Pipeline ──
  protected readonly pipelineModes: { value: PipelineType; label: string }[] = [
    { value: 'deterministic', label: 'Deterministic' },
    { value: 'dynamic', label: 'Dynamic' },
  ];
  protected readonly pipeline = computed(() => this.draft().pipeline);
  private readonly agentList = signal<AgentConfigResponse[]>([]);
  protected readonly agentsLoaded = signal(false);

  /**
   * Sub-agent candidates: agents of any type, never this agent itself. Draft-only ones (never
   * promoted) can be picked — the Test page runs their draft — but are flagged until promoted.
   */
  protected readonly subAgentChoices = computed(() =>
    this.agentList()
      .filter(r => r.config.id !== this.draft().id)
      .map(r => ({ id: r.config.id, name: r.config.name, enabled: r.config.enabled, execution: r.config.execution, standalone: r.config.standalone, draftOnly: r.status === 'draft' }))
      .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id)),
  );
  /**
   * Agents offered for `target`: never standalone pipelines; delivery and synthesizer take pipeline
   * agents only. A stale pick that no longer qualifies stays listed so it can be unticked.
   */
  protected choicesFor(target: RefTarget) {
    const fits = (c: ReturnType<typeof this.subAgentChoices>[number]) =>
      !(c.execution === 'pipeline' && c.standalone) && (!this.isSingle(target) || c.execution === 'pipeline_agent');
    return this.subAgentChoices().filter(c => fits(c) || this.hasRef(target, c.id));
  }
  private readonly agentNames = computed(() => new Map(this.agentList().map(r => [r.config.id, r.config.name])));
  private readonly agentExecutions = computed(() => new Map(this.agentList().map(r => [r.config.id, r.config.execution])));

  /** Relaying tool output only applies when the referenced agent is a pipeline agent. */
  protected canRelay(id: string): boolean {
    return this.agentExecutions().get(id) === 'pipeline_agent';
  }

  /** Stage shown below the stage list (clamped, since stages can be removed). */
  protected readonly selectedStage = signal(0);
  protected readonly stageIndex = computed(() => Math.min(this.selectedStage(), Math.max(0, (this.pipeline()?.stages.length ?? 1) - 1)));

  protected readonly agentName = (id: string) => this.agentNames().get(id) || id;
  private readonly agentsById = computed(() => new Map(this.agentList().map(r => [r.config.id, r])));

  /** What's wrong with a selected sub-agent: unknown id, itself, or draft-only (a warning). */
  protected readonly refIssue = (id: string): { label: string; title: string; cls: string } | null => {
    if (!this.agentsLoaded()) return null;
    const r = this.agentsById().get(id);
    if (!r) return { label: 'missing', title: 'No agent with this id', cls: 'bg-red-50 text-red-700' };
    if (r.config.id === this.draft().id) return { label: 'self', title: 'A pipeline cannot include itself', cls: 'bg-red-50 text-red-700' };
    if (r.status !== 'draft') return null;
    return { label: 'draft only', title: 'Not promoted yet — has no live version', cls: 'bg-amber-50 text-amber-700' };
  };

    // ── System prompt ──
  /** Rough token estimate (~4 chars/token) — just a size hint. */
  // ── Response format ──
  /** Enabled schemas (`/admin/schemas`), by id. */
  private readonly schemas = signal<Schema[]>([]);
  protected readonly schemasLoaded = signal(false);
  protected readonly schemaOptions = computed<TwangDropdownOption[]>(() =>
    withCurrent(
      [
        { value: '', label: 'None — free-form text' },
        ...this.schemas().filter(s => s.enabled).map((s): TwangDropdownOption => ({ value: s.id, label: s.name ? `${s.id} — ${s.name}` : s.id })),
      ],
      this.draft().response_format_schema_id,
    ),
  );
  /** The selected schema's document, indented; empty when none is selected or it isn't found. */
  protected readonly schemaDocument = computed(() => {
    const schema = this.schemas().find(s => s.id === this.draft().response_format_schema_id);
    if (!schema) return '';
    try {
      return JSON.stringify(JSON.parse(schema.schema_json), null, 2);
    } catch {
      return schema.schema_json;
    }
  });

  protected readonly promptTokens = computed(() => Math.ceil(this.draft().system_prompt.length / 4));

  /** Section tabs; pipelines edit their stages / available agents inside the Pipeline tab. */
  protected readonly nav = computed<NavItem[]>(() => [
    { id: 'sec-general', label: 'General', depth: 0 },
    { id: 'sec-prompt', label: 'System prompt', depth: 0 },
    ...(this.isPipeline() ? [{ id: 'sec-pipeline', label: `Pipeline · ${this.mode() === 'deterministic' ? 'Deterministic' : 'Dynamic'}`, depth: 0 as const }] : []),
    ...(this.hasTools() ? [{ id: 'sec-tools', label: 'Tools', depth: 0 as const }] : []),
    { id: 'sec-response', label: 'Response format', depth: 0 },
  ]);

  constructor() {
    const destroyRef = this.destroyRef;

    this.configService
      .getAgents()
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe({
        next: agents => {
          this.agentList.set(agents);
          this.agentsLoaded.set(true);
        },
        error: err => {
          console.error('Failed to load agents', err);
          this.agentsLoaded.set(true);
        },
      });

    this.loadToolSource('registry', this.configService.getTools(), destroyRef);
    this.loadToolSource('mcp', this.configService.getMcpTools(), destroyRef);

    this.configService
      .getSchemas('admin')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe({
        next: schemas => {
          this.schemas.set(schemas);
          this.schemasLoaded.set(true);
        },
        error: err => {
          console.error('Failed to load schemas', err);
          this.schemasLoaded.set(true);
        },
      });

    this.configService
      .getPresetChoices()
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(choices => this.presetChoices.set(choices));

    this.configService
      .getProviders()
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe({
        next: providers => this.providers.set(providers),
        error: err => {
          console.error('Failed to load providers', err);
          this.providersError.set("Couldn't load providers.");
        },
      });

    // Edit mode: nothing is created by opening the editor. Edit the agent's existing draft if it has
    // one; otherwise edit a copy of its live config — the first Save creates the draft (see save()).
    const id = this.agentId();
    if (id) {
      this.loading.set(true);
      forkJoin({ agents: this.configService.getAgents(), versions: this.configService.getAgentVersions(id) })
        .pipe(takeUntilDestroyed(destroyRef))
        .subscribe({
          next: ({ agents, versions }) => {
            const agent = agents.find(a => a.config.id === id);
            const draft = versions.find(v => v.status === 'Draft') ?? null;
            if (!agent && !draft) {
              this.loadError.set(`Agent "${id}" doesn't exist.`);
              this.loading.set(false);
              return;
            }
            this.agentList.set(agents);
            this.agentsLoaded.set(true);
            this.versions.set(versions);
            this.draftVersion.set(draft);
            this.liveVersion$.set(agent?.live_version ?? null);
            this.edit(draft?.config ?? agent!.config);
            this.loading.set(false);
          },
          error: err => {
            console.error('Failed to load agent', err);
            this.loadError.set(errorText(err, "Couldn't load the agent."));
            this.loading.set(false);
          },
        });
    }

    effect(() => {
      const name = this.isNew() ? 'New agent' : this.original().name || this.agentId() || 'Agent';
      this.breadcrumbs.set([
        { label: name },
        ...(this.isNew()
          ? []
          : [
              {
                label: this.draftVersion()
                  ? `Edit · v${this.draftVersion()!.version} draft`
                  : this.liveVersion$() != null
                    ? `Edit · from live v${this.liveVersion$()}`
                    : 'Edit',
              },
            ]),
      ]);
    });
    effect(() => this.breadcrumbs.actions.set(this.headerActions() ?? null));
    rememberCurrentAgent(this.agentId());
    destroyRef.onDestroy(() => this.breadcrumbs.clear());
  }

  protected patch(changes: Partial<AgentConfig>): void {
    this.mutate(d => ({ ...d, ...changes }));
  }

  /** Merges into `llm_config`; all-unset collapses back to `null` (no override). */
  protected setLlm(changes: Partial<LlmConfig>): void {
    this.mutate(d => ({ ...d, llm_config: mergedLlm(d.llm_config, changes) }));
  }

  protected setProvider(value: string): void {
    this.setLlm(this.providerChange(value, this.llm().model));
  }

  /** Changing provider drops a model that the new provider doesn't have. */
  private providerChange(value: string, model: string | null): Partial<LlmConfig> {
    const llm = value || null;
    const keep = !!llm && !!model && !!this.providers().find(p => p.id === llm)?.models.some(m => m.id === model);
    return { llm, model: keep ? model : null };
  }

  protected toggleTool(source: ToolSource, name: string): void {
    const field = this.toolSources[source].field;
    this.mutate(d => ({
      ...d,
      [field]: d[field].includes(name) ? d[field].filter(t => t !== name) : [...d[field], name],
    }));
  }

  private loadToolSource(source: ToolSource, request: Observable<ToolDefinition[]>, destroyRef: DestroyRef): void {
    const src = this.toolSources[source];
    request.pipe(takeUntilDestroyed(destroyRef)).subscribe({
      next: defs => {
        src.defs.set(defs);
        src.loaded.set(true);
      },
      error: err => {
        console.error(`Failed to load ${src.label} tools`, err);
        src.error.set(`Couldn't load ${src.label} tools.`);
        src.loaded.set(true);
      },
    });
  }

  // ── Pipeline edits ──

  protected updatePipeline(changes: Partial<PipelineConfig>): void {
    this.mutate(d => ({ ...d, pipeline: { ...(d.pipeline ?? blankPipeline()), ...changes } }));
  }

  /** Switching mode keeps both stages and available agents, so flipping back loses nothing. */
  protected setMode(mode: PipelineType): void {
    this.updatePipeline({ type: mode });
  }

  protected addStage(): void {
    const stages = this.pipeline()?.stages ?? [];
    this.updatePipeline({ stages: [...stages, { name: `stage-${stages.length + 1}`, parallel: true, sub_agents: [] }] });
    this.selectStage(stages.length);
  }

  protected updateStage(index: number, changes: Partial<PipelineStage>): void {
    this.updatePipeline({ stages: (this.pipeline()?.stages ?? []).map((s, i) => (i === index ? { ...s, ...changes } : s)) });
  }

  protected removeStage(index: number): void {
    this.updatePipeline({ stages: (this.pipeline()?.stages ?? []).filter((_, i) => i !== index) });
    if (this.selectedStage() >= index) this.selectedStage.update(i => Math.max(0, i - 1));
  }

  /** The selection follows the moved stage. */
  protected moveStage(index: number, delta: number): void {
    const stages = this.pipeline()?.stages ?? [];
    this.updatePipeline({ stages: moved(stages, index, delta) });
    if (this.selectedStage() === index) this.selectedStage.set(Math.max(0, Math.min(stages.length - 1, index + delta)));
  }

  // Sub-agent references for a stage or the dynamic pipeline's available agents.
  protected refs(target: RefTarget): AvailableAgent[] {
    if (target.kind === 'delivery') return this.draft().delivery ? [this.draft().delivery!.agent] : [];
    const p = this.pipeline();
    if (!p) return [];
    if (target.kind === 'synthesizer') return p.synthesizer ? [p.synthesizer] : [];
    return target.kind === 'stage' ? (p.stages[target.index]?.sub_agents ?? []) : p.available_agents;
  }

  private setRefs(target: RefTarget, refs: AvailableAgent[]): void {
    if (target.kind === 'stage') this.updateStage(target.index, { sub_agents: refs });
    else if (target.kind === 'available') this.updatePipeline({ available_agents: refs });
    else if (target.kind === 'synthesizer') this.updatePipeline({ synthesizer: refs[0] ?? null });
    else this.mutate(d => ({ ...d, delivery: refs[0] ? { agent: refs[0], allowed: d.delivery?.allowed ?? [] } : null }));
  }

  /** Collapsed cards in the Pipeline tab: delivery, stages, available, synthesizer. */
  private readonly collapsed = signal<ReadonlySet<string>>(new Set());

  protected isCollapsed(key: string): boolean {
    return this.collapsed().has(key);
  }

  protected toggleCollapsed(key: string): void {
    this.collapsed.update(set => {
      const next = new Set(set);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  protected isTarget(target: RefTarget): boolean {
    const active = this.activeTarget();
    return !!active && this.targetKey(active) === this.targetKey(target);
  }

  protected selectTarget(target: RefTarget): void {
    this.chosenTarget.set(target.kind === 'stage' ? null : target);
    if (target.kind === 'stage') this.selectedStage.set(target.index);
  }

  /** Opens the stage (name, parallel, sub-agents) and points the agents column at it. */
  protected selectStage(index: number): void {
    this.selectTarget({ kind: 'stage', index });
  }

  protected readonly deliverables = DELIVERABLES;

  protected isAllowed(value: Deliverable): boolean {
    return !!this.draft().delivery?.allowed.includes(value);
  }

  /** Toggles a deliverable, kept in the listed order. */
  protected toggleAllowed(value: Deliverable): void {
    this.mutate(d => {
      if (!d.delivery) return d;
      const has = d.delivery.allowed.includes(value);
      const allowed = DELIVERABLES.map(x => x.value).filter(v => (v === value ? !has : d.delivery!.allowed.includes(v)));
      return { ...d, delivery: { ...d.delivery, allowed } };
    });
  }

  /** Synthesizer and delivery hold one agent: picking another replaces it. */
  protected isSingle(target: RefTarget): boolean {
    return target.kind === 'synthesizer' || target.kind === 'delivery';
  }

  protected hasRef(target: RefTarget, id: string): boolean {
    return this.refs(target).some(r => r.id === id);
  }

  /** Adds (at the end) or removes; existing references keep their per-agent overrides. */
  protected toggleRef(target: RefTarget, id: string): void {
    const refs = this.refs(target);
    const added: AvailableAgent = { id, llm_config: null, relay_tool_output: null };
    this.setRefs(target, refs.some(r => r.id === id) ? refs.filter(r => r.id !== id) : this.isSingle(target) ? [added] : [...refs, added]);
  }

  protected moveRef(target: RefTarget, index: number, delta: number): void {
    this.setRefs(target, moved(this.refs(target), index, delta));
  }

  /** Per list (`targetKey`): the reference whose override panel is open, or null for none. A list not in here opens its first. */
  private readonly openRefs = signal<Record<string, string | null>>({});

  private targetKey(target: RefTarget): string {
    return target.kind === 'stage' ? `stage-${target.index}` : target.kind;
  }

  protected isRefOpen(target: RefTarget, id: string): boolean {
    const key = this.targetKey(target);
    const open = key in this.openRefs() ? this.openRefs()[key] : this.refs(target)[0]?.id;
    return open === id;
  }

  protected toggleRefSettings(target: RefTarget, id: string): void {
    const open = this.isRefOpen(target, id) ? null : id;
    this.openRefs.update(refs => ({ ...refs, [this.targetKey(target)]: open }));
  }

  protected updateRef(target: RefTarget, index: number, changes: Partial<AvailableAgent>): void {
    this.setRefs(target, this.refs(target).map((r, i) => (i === index ? { ...r, ...changes } : r)));
  }

  protected setRefLlm(target: RefTarget, index: number, changes: Partial<LlmConfig>): void {
    this.updateRef(target, index, { llm_config: mergedLlm(this.refs(target)[index]?.llm_config ?? null, changes) });
  }

  protected setRefProvider(target: RefTarget, index: number, value: string): void {
    this.setRefLlm(target, index, this.providerChange(value, this.refs(target)[index]?.llm_config?.model ?? null));
  }

  /** Create mode only: switching to/from a pipeline adds or drops the pipeline settings. */
  protected setExecution(execution: ExecutionType): void {
    this.mutate(d => ({
      ...d,
      execution,
      // Pipeline agents only run inside a pipeline, never on their own.
      standalone: execution === 'pipeline_agent' ? false : d.standalone,
      pipeline: execution === 'pipeline' ? (d.pipeline ?? blankPipeline()) : null,
    }));
  }

  /** Starts editing `config` (normalised: a pipeline always edits through `pipeline`). */
  private edit(config: AgentConfig): void {
    const next = normalised(config);
    this.original.set(structuredClone(next));
    this.draft.set(structuredClone(next));
  }

  protected save(): void {
    const config = this.forSave(this.draft());
    this.saving.set(true);
    this.saveError.set(null);
    const done = () => this.saving.set(false);
    const fail = (fallback: string) => (err: unknown) => {
      console.error(fallback, err);
      this.saveError.set(errorText(err, fallback));
      done();
    };

    if (this.isNew()) {
      // Create → v1 draft, then continue in edit mode for that agent (which reopens the same draft).
      this.configService.createAgent(config).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: version => {
          this.original.set(structuredClone(config)); // no "unsaved changes" flash on the way out
          done();
          this.router.navigate(['/admin', 'config', 'agents', version.agent_id, 'edit'], { replaceUrl: true });
        },
        error: fail("Couldn't create the agent."),
      });
      return;
    }

    // First save of this edit: create the draft now (the backend copies the live config, adding a v1
    // baseline for agents that predate versioning), then save the edits into it.
    const agentId = this.agentId()!;
    const existing = this.draftVersion();
    const target$ = existing ? of(existing) : this.configService.openAgentDraft(agentId);
    target$
      .pipe(
        switchMap(version => this.configService.saveAgentDraft(agentId, version.version, config).pipe(map(() => version))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: version => {
          this.draftVersion.set(version);
          this.original.set(structuredClone(config));
          this.draft.set(structuredClone(config));
          done();
          this.loadVersions();
        },
        error: fail("Couldn't save the draft."),
      });
  }

  /** The config as saved: synthesizer and delivery dropped unless a standalone pipeline; pipeline agents never standalone. */
  private forSave(config: AgentConfig): AgentConfig {
    // The inline schema is gone: agents carry only `response_format_schema_id`; drop it from configs saved before.
    const { response_format_schema: _legacy, ...current } = config as AgentConfig & { response_format_schema?: unknown };
    config = current;
    // A pipeline agent is never standalone; clears the flag on older configs saved with it on.
    if (config.execution === 'pipeline_agent' && config.standalone) config = { ...config, standalone: false };
    if (config.execution === 'pipeline' && config.standalone) return config;
    const { delivery: _d, ...rest } = config;
    if (!config.pipeline) return rest;
    const { synthesizer: _s, ...pipeline } = config.pipeline;
    return { ...rest, pipeline };
  }

  private loadVersions(): void {
    const id = this.agentId();
    if (!id) return;
    this.configService.getAgentVersions(id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: versions => this.versions.set(versions),
      error: err => console.error('Failed to load versions', err),
    });
  }

  /** Every edit goes through here; ignored while a promoted version is on screen. */
  private mutate(fn: (config: AgentConfig) => AgentConfig): void {
    if (this.readOnly()) return;
    this.draft.update(fn);
  }

  protected isShown(v: AgentConfigVersion): boolean {
    const viewing = this.viewing();
    return viewing ? viewing.version === v.version : v.version === this.draftVersion()?.version;
  }

  /** Draft → edit it; promoted → show it read-only (the working copy is kept aside). */
  protected openVersion(v: AgentConfigVersion): void {
    if (v.status === 'Draft') return this.backToEditing();
    if (!this.viewing()) this.stashedDraft = this.draft();
    this.viewing.set(v);
    this.draft.set(structuredClone(normalised(v.config)));
  }

  protected backToEditing(): void {
    if (!this.viewing()) return;
    this.viewing.set(null);
    if (this.stashedDraft) this.draft.set(this.stashedDraft);
    this.stashedDraft = null;
  }

  protected discardDraft(): void {
    const d = this.draftVersion();
    if (!d) return;
    this.busy.set(true);
    this.configService.discardAgentDraft(d.agent_id, d.version).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false);
        this.confirmDiscard.set(false);
        if (!this.hasLive()) {
          // A never-promoted agent is gone with its only draft.
          this.router.navigate(['/admin', 'config', 'agents']);
          return;
        }
        // Back to editing a copy of the live config; the next Save starts a fresh draft.
        const live = this.agentList().find(a => a.config.id === d.agent_id)?.config;
        this.draftVersion.set(null);
        this.backToEditing();
        if (live) this.edit(live);
        this.loadVersions();
      },
      error: err => {
        console.error('Failed to discard draft', err);
        this.busy.set(false);
        this.confirmDiscard.set(false);
        this.saveError.set(errorText(err, "Couldn't discard the draft."));
      },
    });
  }

  protected promoteDraft(): void {
    const d = this.draftVersion();
    if (!d || this.dirty()) return;
    this.busy.set(true);
    this.configService.promoteAgentDraft(d.agent_id, d.version).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false);
        this.router.navigate(['/admin', 'config', 'agents']);
      },
      error: err => {
        console.error('Failed to promote', err);
        this.busy.set(false);
        this.saveError.set(errorText(err, "Couldn't promote the draft."));
      },
    });
  }

  protected discard(): void {
    this.saveError.set(null);
    this.draft.set(structuredClone(this.original()));
  }

  protected goTo(sectionId: string): void {
    this.activeSection.set(sectionId);
  }
}
