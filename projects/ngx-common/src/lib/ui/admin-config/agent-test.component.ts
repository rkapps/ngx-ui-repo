import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, signal, type TemplateRef, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { TwangButtonComponent, TwangDropdownComponent, type TwangDropdownOption } from 'ngx-twang-ui';
import { forkJoin, map, type Subscription } from 'rxjs';
import {
  type AgentConfig,
  type AgentConfigResponse,
  type AgentConfigVersion,
  AdminConfigService,
  EXECUTION_TYPE_LABELS,
  type LlmConfig,
  type Preset,
  type PresetChoice,
  type ProviderConfig,
} from '../../services/admin-config.service';
import { type AgentTestSession, AgentTestSessions, type TestVersionChoice } from '../../services/agent-test-sessions';
import { PageBreadcrumbs } from '../breadcrumbs/page-breadcrumbs';
import { ChatComponent } from '../chat/chat.component';
import type { ChatMessage } from '../chat/chat-message';
import { ADMIN_RIGHT_WIDTH } from '../admin-page/admin-layout';
import { ThreePanelLayoutComponent } from '../three-panel-layout/three-panel-layout.component';
import { rememberCurrentAgent } from './config-sections';

type Choice = TestVersionChoice;

/** A preset as a dropdown option: its id, with the summary as a hint. */
const presetOption = (p: PresetChoice): TwangDropdownOption => ({ value: p.id, label: p.summary ? `${p.id} — ${p.summary}` : p.id });


/** One row of the sub-agent tree; `parent` is null for the pipeline's own (top-level) sub-agents. */
interface SubAgentNode { id: string; depth: number; role?: 'delivery' | 'synthesizer'; parent: string | null; hasChildren: boolean; }

/**
 * Admin > Config > Agents > Test: chat with an agent — mostly its draft — without saving anything.
 * The right panel's Setup tab picks the agent (draft or live), the LLM override and, for pipelines,
 * draft or live for each sub-agent (all the way down nested pipelines; drafts by default); each run sends those as `POST /admin/agents/test` (drafts as
 * override configs, continuing from the previous response id). Nothing is saved on the server: the final chunk
 * carries the run's execution, kept with the conversation in the in-browser `AgentTestSessions`, and
 * View execution (header) opens the last run on the shared execution page.
 */
@Component({
  selector: 'app-agent-test',
  standalone: true,
  // Fill the admin body's height, so the chat reaches the bottom.
  host: { class: 'flex min-h-0 flex-1 flex-col' },
  imports: [
    ChatComponent,
    LucideAngularModule,
    NgTemplateOutlet,
    ThreePanelLayoutComponent,
    TwangButtonComponent,
    TwangDropdownComponent,
  ],
  template: `
    @if (loading()) {
      <div class="flex min-h-[50vh] items-center justify-center gap-2 rounded-lg border border-border bg-white p-8 text-sm text-text-muted">
        <lucide-icon name="loader-circle" [size]="16" class="animate-spin" /> Loading…
      </div>
    } @else if (loadError() || !agent()) {
      <div class="flex min-h-[50vh] items-center justify-center rounded-lg border border-border bg-white p-8 text-sm text-red-600">
        {{ loadError() || 'Agent "' + agentId() + '" doesn\'t exist.' }}
      </div>
    } @else {
      <app-three-panel-layout
        [showLeft]="false"
        rightTitle="Setup"
        [rightWidth]="rightWidth"
        storageKey="admin.config.agent-test.layout"
        [fill]="true"
      >
        <!-- Middle: the chat, filling the page height (the layout's "fill"). -->
        <div middle class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-white">
          <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
            <span class="text-sm font-semibold text-primary-600">{{ agent()?.config?.name || agentId() }}</span>
            <span class="rounded px-1.5 py-0.5" [class]="choiceFor(agentId()) === 'draft' ? 'bg-amber-50 text-amber-700' : 'bg-green-50 text-green-700'">
              {{ versionLabel(agentId(), choiceFor(agentId())) }}
            </span>
            @if (draftSubCount()) {
              <span class="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">{{ draftSubCount() }} sub-agent draft{{ draftSubCount() === 1 ? '' : 's' }}</span>
            }
            <span class="text-text-muted">· {{ llmSummary() }}</span>
            <twang-button
              class="ml-auto"
              variant="default"
              size="sm"
              icon="trash-2"
              label="Clear"
              [disabled]="generating() || !messages().length"
              (buttonClick)="clear()"
            />
          </div>
          <ngx-chat
            class="min-h-0 flex-1"
            [messages]="messages()"
            [status]="status()"
            [errorAgents]="errorAgents()"
            [statusBusy]="generating()"
            [errorMessage]="error()"
            [generating]="generating()"
            [clearTrigger]="clearTrigger()"
            [promptHistoryKey]="'agent:' + agentId()"
            (send)="run($event)"
            (stop)="stop()"
          />
        </div>

        <!-- Right: setup — agent (draft/live), LLM override, sub-agents (draft/live) -->
        <div right>
          <div class="flex flex-col gap-5 p-4 text-sm">
            <!-- 1. Agent -->
            <section class="flex flex-col gap-3">
              <span class="text-xs font-semibold uppercase tracking-wider text-text-muted">Agent</span>
              <twang-dropdown [options]="agentOptions()" [value]="agentId()" [disabled]="generating()" (valueChange)="selectAgent($event)" />
              @if (agent(); as a) {
                @if (choicesFor(a.config.id).length > 1) {
                  <div class="flex">
                    <ng-container *ngTemplateOutlet="choicePicker; context: { $implicit: a.config.id }" />
                  </div>
                }
              }
            </section>

            <!-- 2. LLM override -->
            <section class="flex flex-col gap-3 border-t border-border pt-4">
              <span class="text-xs font-semibold uppercase tracking-wider text-text-muted">LLM</span>
              <div class="flex flex-col gap-3">
                <div class="flex flex-col gap-1.5">
                  <label class="text-xs font-medium text-text-muted">Provider</label>
                  <twang-dropdown [options]="providerOptions()" [value]="llm().llm ?? ''" (valueChange)="setProvider($event)" />
                </div>
                <div class="flex flex-col gap-1.5">
                  <label class="text-xs font-medium text-text-muted">Model</label>
                  <twang-dropdown
                    [options]="modelOptions()"
                    [value]="llm().model ?? ''"
                    [disabled]="!llm().llm"
                    (valueChange)="setLlm({ model: $event || null })"
                  />
                </div>
                <div class="flex flex-col gap-1.5">
                  <label class="text-xs font-medium text-text-muted">Preset</label>
                  <twang-dropdown [options]="presetOptions()"[value]="llm().preset ?? ''" (valueChange)="setLlm({ preset: $any($event) || null })" />
                </div>
              </div>
            </section>

            <!-- 3. Sub-agents (pipelines) -->
            @if (subAgentIds().length) {
              <section class="flex flex-col gap-1 border-t border-border pt-4">
                <div class="mb-1 flex items-center gap-2">
                  <span class="text-xs font-semibold uppercase tracking-wider text-text-muted">Sub-agents</span>
                  <span class="text-xs text-text-muted">{{ subAgentIds().length }}</span>
                  @if (expandableIds().length) {
                    <button
                      type="button"
                      class="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-primary-600 hover:bg-surface-muted"
                      (click)="toggleAllSubAgents()"
                    >
                      <lucide-icon [name]="allExpanded() ? 'chevrons-down-up' : 'chevrons-up-down'" [size]="14" />
                      {{ allExpanded() ? 'Collapse all' : 'Expand all' }}
                    </button>
                  }
                </div>
                @for (node of visibleSubAgents(); track node.id) {
                  @let id = node.id;
                  <div class="flex items-center gap-1.5 rounded-md border border-border py-1 pl-1 pr-2" [style.margin-left.rem]="node.depth * 0.75">
                    @if (node.hasChildren) {
                      <button
                        type="button"
                        class="flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-muted hover:text-text"
                        [attr.aria-expanded]="expanded().has(id)"
                        [attr.aria-label]="(expanded().has(id) ? 'Collapse ' : 'Expand ') + id"
                        (click)="toggleSubAgent(id)"
                      >
                        <lucide-icon name="chevron-right" [size]="14" class="transition-transform" [class.rotate-90]="expanded().has(id)" />
                      </button>
                    } @else {
                      <span class="w-5 shrink-0"></span>
                    }
                    <div class="min-w-0 flex-1">
                      <div class="truncate leading-tight">{{ agentById(id)?.config?.name || id }}</div>
                      <div class="truncate font-mono text-[11px] leading-tight text-text-muted">{{ id }}</div>
                    </div>
                    @if (node.role) {
                      <span class="shrink-0 rounded bg-surface-muted px-1.5 py-0.5 text-[10px] uppercase text-text-muted">{{ node.role }}</span>
                    }
                    @if (!agentById(id)) {
                      <span class="rounded bg-red-50 px-1.5 py-0.5 text-[10px] uppercase text-red-700">missing</span>
                    } @else if (choicesFor(id).length > 1) {
                      <ng-container *ngTemplateOutlet="choicePicker; context: { $implicit: id }" />
                    }
                  </div>
                }
              </section>
            }

            @if (setupError()) {
              <p class="text-xs text-red-600">{{ setupError() }}</p>
            }
          </div>
        </div>
      </app-three-panel-layout>
    }

    <!-- Draft | Live switch for one agent (Draft only offered when it has one). -->
    <ng-template #choicePicker let-id>
      <span class="ml-auto inline-flex shrink-0 rounded-lg border border-border p-0.5 text-xs" role="radiogroup" [attr.aria-label]="'Version of ' + id">
        @for (c of choicesFor(id); track c) {
          <button
            type="button"
            role="radio"
            class="rounded-md px-2 py-0.5 transition-colors"
            [class]="choiceFor(id) === c ? (c === 'draft' ? 'bg-amber-50 font-medium text-amber-700' : 'bg-green-50 font-medium text-green-700') : 'text-text-muted hover:text-text'"
            [attr.aria-checked]="choiceFor(id) === c"
            [disabled]="generating()"
            (click)="setChoice(id, c)"
          >{{ versionLabel(id, c) }}</button>
        }
      </span>
    </ng-template>

    <!-- Rendered on the right of the admin header via PageBreadcrumbs.actions. -->
    <ng-template #headerActions>
      <twang-button
        variant="primary"
        size="sm"
        icon="git-branch"
        label="View execution"
        [title]="hasLastRun() ? 'Open the last run on the execution page' : 'Run a prompt first'"
        [disabled]="!hasLastRun()"
        (buttonClick)="viewExecution()"
      />
    </ng-template>
  `,
})
export class AgentTestComponent {
  private readonly configService = inject(AdminConfigService);
  protected readonly rightWidth = ADMIN_RIGHT_WIDTH;
  private readonly breadcrumbs = inject(PageBreadcrumbs);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly executionLabel = (e: AgentConfig['execution']) => EXECUTION_TYPE_LABELS[e] ?? e;

  /** The agent under test — from the URL; the Agent dropdown navigates. */
  private readonly route = inject(ActivatedRoute);
  protected readonly agentId = toSignal(this.route.paramMap.pipe(map(p => p.get('id') ?? '')), { requireSync: true });
  /** Opened from the editor (`agents/:id/edit/test`) rather than the Agents table (`agents/:id/test`). */
  private readonly fromEdit = !!this.route.snapshot.data['fromEdit'];
  /** This page's own route, per agent — for the execution link and agent switching. */
  private testPath(id: string): string[] {
    return ['/admin', 'config', 'agents', id, ...(this.fromEdit ? ['edit'] : []), 'test'];
  }

  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly setupError = signal<string | null>(null);

  private readonly agents = signal<AgentConfigResponse[]>([]);
  private readonly providers = signal<ProviderConfig[]>([]);
  private readonly agentMap = computed(() => new Map(this.agents().map(a => [a.config.id, a])));
  protected readonly agentById = (id: string) => this.agentMap().get(id) ?? null;
  protected readonly agent = computed(() => this.agentById(this.agentId()));

  // ── Draft or live, per agent id ──
  /** Draft versions fetched so far (null = the agent has none). */
  private readonly drafts = signal<Record<string, AgentConfigVersion | null>>({});
  /** Setup, conversation and runs live in the in-browser session for this agent (nothing is saved). */
  private readonly sessions = inject(AgentTestSessions);
  private readonly session = computed(() => this.sessions.get(this.agentId()));
  private readonly choices = computed(() => this.session().choices);

  /** What can be picked for `id`: Draft when it has one, Live when it has been promoted. */
  protected choicesFor(id: string): Choice[] {
    const a = this.agentById(id);
    if (!a) return [];
    const list: Choice[] = [];
    if (a.draft_version != null) list.push('draft');
    if (a.status !== 'draft') list.push('live');
    return list;
  }

  /** Current pick: explicit choice, else the default — the draft wherever there is one (sub-agents too), else live. */
  protected choiceFor(id: string): Choice {
    const available = this.choicesFor(id);
    const picked = this.choices()[id];
    if (picked && available.includes(picked)) return picked;
    return available.includes('draft') ? 'draft' : (available[0] ?? 'live');
  }

  protected versionLabel(id: string, choice: Choice): string {
    const a = this.agentById(id);
    if (choice === 'draft') return a?.draft_version != null ? `Draft v${a.draft_version}` : 'Draft';
    return a?.live_version != null ? `Live v${a.live_version}` : 'Live';
  }

  /** The config that will run for `id` under the current choices (null while its draft loads). */
  private configFor(id: string): AgentConfig | null {
    const a = this.agentById(id);
    if (!a) return null;
    if (this.choiceFor(id) === 'draft') return this.drafts()[id]?.config ?? null;
    return a.config; // live (for live agents `config` is the live one)
  }

  /**
   * Every agent below the one under test, depth-first: each pipeline's delivery agent, stage
   * sub-agents and available agents, then its synthesizer, followed down through whichever config (draft or live) is chosen for it, so
   * nested pipelines' agents are included too. `depth` 0 = a direct child. Each agent appears once
   * (first place it's reached), which also stops cycles. A draft still loading is listed but not
   * followed yet — this recomputes when it arrives.
   */
  protected readonly subAgentTree = computed(() => {
    this.drafts();
    this.choices();
    const root = this.agentId();
    const seen = new Set([root]);
    const out: SubAgentNode[] = [];
    const visit = (id: string, depth: number) => {
      const p = this.configFor(id);
      const pipeline = p?.execution === 'pipeline' ? p.pipeline : null;
      if (!pipeline) return;
      const children: { id: string; role?: 'delivery' | 'synthesizer' }[] = [
        ...(p!.delivery ? [{ id: p!.delivery.agent.id, role: 'delivery' as const }] : []),
        ...pipeline.stages.flatMap(s => s.sub_agents.map(r => ({ id: r.id }))),
        ...pipeline.available_agents.map(r => ({ id: r.id })),
        ...(pipeline.synthesizer ? [{ id: pipeline.synthesizer.id, role: 'synthesizer' as const }] : []),
      ];
      for (const child of children) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        const node: SubAgentNode = { ...child, depth, parent: id === root ? null : id, hasChildren: false };
        out.push(node);
        const before = out.length;
        visit(child.id, depth + 1);
        node.hasChildren = out.length > before;
      }
    };
    visit(root, 0);
    return out;
  });

  /** Sub-agents whose children are showing; empty at first, so only the top level shows. */
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
  /** Sub-agents that have children of their own (the ones with a chevron). */
  protected readonly expandableIds = computed(() => this.subAgentTree().filter(n => n.hasChildren).map(n => n.id));
  protected readonly allExpanded = computed(() => {
    const open = this.expanded();
    return this.expandableIds().every(id => open.has(id));
  });
  /** The tree as shown: top-level sub-agents, plus the children of every expanded agent whose own parents are expanded. */
  protected readonly visibleSubAgents = computed(() => {
    const open = this.expanded();
    const shown = new Set<string>();
    return this.subAgentTree().filter(n => {
      const visible = n.parent === null || (shown.has(n.parent) && open.has(n.parent));
      if (visible) shown.add(n.id);
      return visible;
    });
  });

  protected toggleSubAgent(id: string): void {
    this.expanded.update(open => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected toggleAllSubAgents(): void {
    this.expanded.set(this.allExpanded() ? new Set() : new Set(this.expandableIds()));
  }
  protected readonly subAgentIds = computed(() => this.subAgentTree().map(n => n.id));

  protected readonly draftSubCount = computed(() => this.subAgentIds().filter(id => this.choiceFor(id) === 'draft').length);

  protected readonly agentOptions = computed<TwangDropdownOption[]>(() =>
    [...this.agents()]
      .sort((a, b) => (a.config.name || a.config.id).localeCompare(b.config.name || b.config.id))
      .map(a => ({
        value: a.config.id,
        label: `${a.config.name || a.config.id} · ${this.executionLabel(a.config.execution)}${a.draft_version != null ? ' · draft' : ''}`,
      })),
  );

  // ── LLM override ──
  protected readonly llm = computed(() => this.session().llm);
  protected readonly providerOptions = computed<TwangDropdownOption[]>(() => [
    { value: '', label: "Agent's setting" },
    ...this.providers()
      .filter(p => p.enabled)
      .sort((a, b) => a.llm.localeCompare(b.llm))
      .map(p => ({ value: p.id, label: p.llm })),
  ]);
  protected readonly modelOptions = computed<TwangDropdownOption[]>(() => {
    const provider = this.providers().find(p => p.id === this.llm().llm);
    // No provider override → the agent's own model applies; with one, pick from its enabled models,
    // default (marked `*`) first (setProvider pre-selects it, so there's no separate "default" entry).
    if (!provider) return [{ value: '', label: "Agent's setting" }];
    const isDefault = (id: string) => (id === provider.default_model ? 0 : 1);
    return provider.models
      .filter(m => m.enabled)
      .sort((a, b) => isDefault(a.id) - isDefault(b.id) || a.id.localeCompare(b.id))
      .map(m => ({ value: m.id, label: m.id === provider.default_model ? `${m.id} *` : m.id }));
  });
  /**
   * Provider and model a run will use (the request needs both): the override if set, else the tested
   * config's own LLM settings, with the provider's default model filling a missing model.
   */
  protected readonly resolvedLlm = computed<{ llm: string; model: string } | null>(() => {
    const override = this.llm();
    const own = this.configFor(this.agentId())?.llm_config;
    const llm = override.llm || own?.llm || null;
    if (!llm) return null;
    const provider = this.providers().find(p => p.id === llm);
    const model = override.model || (override.llm ? null : own?.model) || provider?.default_model || null;
    return model ? { llm, model } : null;
  });
  /** Enabled LLM presets (`/admin/llm_presets`). */
  private readonly presetChoices = signal<PresetChoice[]>([]);
  /** The override choices, keeping a chosen preset that's no longer listed visible. */
  protected readonly presetOptions = computed<TwangDropdownOption[]>(() => {
    const options = [{ value: '', label: "Agent's setting" }, ...this.presetChoices().map(presetOption)];
    const current = this.llm().preset;
    return current && !options.some(o => o.value === current) ? [...options, { value: current, label: `${current} (not configured)` }] : options;
  });
  /** Preset a run will use: the override, else the tested config's own (null = server default). */
  protected readonly resolvedPreset = computed<Preset | null>(() => this.llm().preset ?? this.configFor(this.agentId())?.llm_config?.preset ?? null);

  protected readonly llmSummary = computed(() => {
    const r = this.resolvedLlm();
    const preset = this.resolvedPreset();
    return r ? `${r.llm} / ${r.model}${preset ? ' / ' + preset : ''}` : 'no LLM set';
  });

  // ── Conversation ──
  protected readonly messages = computed(() => this.session().messages);
  protected readonly generating = signal(false);
  protected readonly status = signal('');
  protected readonly errorAgents = signal<string[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly clearTrigger = signal(0);
  private run$: Subscription | null = null;

  /** Whether the most recent run returned an execution to open. */
  protected readonly hasLastRun = computed(() => {
    const s = this.session();
    return !!s.lastRunId && !!s.executions[s.lastRunId];
  });
  /** View execution, shown on the right of the admin header. */
  private readonly headerActions = viewChild<TemplateRef<unknown>>('headerActions');

  constructor() {
    this.configService
      .getPresetChoices()
      .pipe(takeUntilDestroyed())
      .subscribe(choices => this.presetChoices.set(choices));

    forkJoin({ agents: this.configService.getAgents(), providers: this.configService.getProviders() })
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: ({ agents, providers }) => {
          this.agents.set(agents);
          this.providers.set(providers);
          this.loading.set(false);
        },
        error: err => {
          console.error('Failed to load agents', err);
          this.loadError.set("Couldn't load agents.");
          this.loading.set(false);
        },
      });

    // Fetch the drafts the current setup needs (the agent and any sub-agent switched to draft).
    effect(() => {
      if (this.loading()) return;
      const needed = [this.agentId(), ...this.subAgentIds()].filter(id => this.choiceFor(id) === 'draft' && !(id in this.drafts()));
      for (const id of needed) this.loadDraft(id);
    });

    effect(() => {
      const name = { label: this.agent()?.config.name || this.agentId() };
      const edit = { label: 'Edit', path: ['/admin', 'config', 'agents', this.agentId(), 'edit'] };
      this.breadcrumbs.set(this.fromEdit ? [name, edit, { label: 'Test' }] : [name, { label: 'Test' }]);
    });
    effect(() => this.breadcrumbs.actions.set(this.headerActions() ?? null));
    effect(() => rememberCurrentAgent(this.agentId()));
    this.destroyRef.onDestroy(() => {
      this.run$?.unsubscribe();
      this.breadcrumbs.clear();
    });
  }

  private loadDraft(id: string): void {
    this.drafts.update(d => ({ ...d, [id]: null })); // mark as requested
    this.configService
      .getAgentVersions(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: versions => this.drafts.update(d => ({ ...d, [id]: versions.find(v => v.status === 'Draft') ?? null })),
        error: err => {
          console.error(`Failed to load draft for ${id}`, err);
          this.setupError.set(`Couldn't load the draft for ${id}.`);
        },
      });
  }

  private updateSession(fn: (s: AgentTestSession) => AgentTestSession): void {
    this.sessions.update(this.agentId(), fn);
  }

  protected selectAgent(id: string): void {
    if (!id || id === this.agentId()) return;
    this.stop(); // each agent keeps its own session
    this.router.navigate(this.testPath(id), { replaceUrl: true });
  }

  protected setChoice(id: string, choice: Choice): void {
    this.updateSession(s => ({ ...s, choices: { ...s.choices, [id]: choice } }));
  }

  protected setLlm(changes: Partial<LlmConfig>): void {
    this.updateSession(s => ({ ...s, llm: { ...s.llm, ...changes } }));
  }

  /** Changing provider drops a model it doesn't offer. */
  protected setProvider(value: string): void {
    const llm = value || null;
    const model = this.llm().model;
    const provider = this.providers().find(p => p.id === llm);
    const keep = !!model && !!provider?.models.some(m => m.id === model);
    // Keep a model the new provider offers; otherwise start from its default.
    this.setLlm({ llm, model: keep ? model : (provider?.default_model ?? null) });
  }

  protected run(prompt: string): void {
    if (this.generating()) return;
    this.setupError.set(null);

    // Every agent in the run travels in `configsm` — the chosen draft or the live config — so the
    // backend never has to find one in storage (a new, never-promoted agent isn't there).
    const configs: Record<string, AgentConfig> = {};
    for (const id of [this.agentId(), ...this.subAgentIds()]) {
      const config = this.configFor(id);
      if (!config) {
        this.setupError.set(
          this.agentById(id) ? `The draft for ${id} hasn't loaded yet — try again in a moment.` : `Sub-agent ${id} doesn't exist.`,
        );
        return;
      }
      configs[id] = config;
    }
    const resolved = this.resolvedLlm();
    if (!resolved) {
      this.setupError.set('Pick an LLM provider (and model) — this agent has none set.');
      return;
    }

    const agentId = this.agentId();
    const id = `run-${this.session().nextId}`;
    this.updateSession(s => ({
      ...s,
      nextId: s.nextId + 1,
      messages: [...s.messages, { id, userContent: prompt, assistantContent: '', streaming: true }],
    }));
    this.generating.set(true);
    this.error.set(null);
    this.status.set('');
    this.errorAgents.set([]);
    this.clearTrigger.update(n => n + 1);

    // Defensive: never let an earlier stream's events or completion reach this run.
    this.run$?.unsubscribe();
    const patch = (changes: Partial<ChatMessage>) =>
      this.sessions.update(agentId, s => ({ ...s, messages: s.messages.map(m => (m.id === id ? { ...m, ...changes } : m)) }));
    let content = '';
    this.run$ = this.configService
      .testAgent({
        agent_id: agentId,
        prompt,
        llm_config: { llm: resolved.llm, model: resolved.model, preset: this.resolvedPreset() },
        prev_response_id: this.session().lastResponseId,
        configsm: configs,
      })
      .subscribe({
      next: event => {
        // Errors, files and failed files stay on the message, so they're kept with the run.
        if (event.type === 'error') {
          this.sessions.update(agentId, s => ({
            ...s,
            messages: s.messages.map(m => (m.id === id ? { ...m, errors: [...(m.errors ?? []), event.message] } : m)),
          }));
          return;
        }
        if (event.type === 'attachment') return patch({ attachment: event.attachment });
        if (event.type === 'attachment_failed') return patch({ attachmentFailed: event.reason });
        const chunk = event.data;
        if (chunk.error) this.errorAgents.update(ids => (ids.includes(chunk.id) ? ids : [...ids, chunk.id]));
        // Statuses accumulate as sent — the backend already formats them (line breaks included).
        if (chunk.status) this.status.update(prev => prev + chunk.status);
        // The run (spinner) lasts until the stream ends, not the final chunk: the PDF follows it.
        if (chunk.content) {
          content += chunk.content;
          patch({ assistantContent: content });
        }
        if (chunk.is_final) {
          this.sessions.update(agentId, s => ({
            ...s,
            executions: { ...s.executions, [id]: chunk.execution ?? null },
            lastRunId: id,
            lastResponseId: chunk.execution?.response_id || s.lastResponseId,
          }));
        }
      },
      error: err => {
        console.error('Test run failed', err);
        patch({ streaming: false });
        this.error.set((err as Error)?.message || 'The test run failed.');
        this.finish();
      },
      complete: () => {
        patch({ streaming: false });
        this.finish();
      },
    });
  }

  protected stop(): void {
    this.run$?.unsubscribe();
    this.updateSession(s => ({ ...s, messages: s.messages.map(m => (m.streaming ? { ...m, streaming: false } : m)) }));
    this.finish();
  }

  protected clear(): void {
    this.stop();
    this.updateSession(s => ({ ...s, messages: [], executions: {}, lastRunId: null, lastResponseId: null }));
    this.error.set(null);
  }

  protected viewExecution(): void {
    if (this.hasLastRun()) this.router.navigate([...this.testPath(this.agentId()), 'execution']);
  }

  /** The last status stays on screen; it's cleared only when the next prompt is sent (or on page entry). */
  private finish(): void {
    this.run$ = null;
    this.generating.set(false);
  }

}
