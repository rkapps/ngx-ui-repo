import { Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { LucideAngularModule } from 'lucide-angular';
import { TwangButtonComponent } from 'ngx-twang-ui';
import { AgentService, type Agent } from '../../services/agent.service';
import type { LlmProvider } from '../../models/llm-provider';
import { ConversationService, type ConversationStrategy, type HistoryMode } from '../../services/conversation.service';
import { ConversationFormComponent } from '../conversation-form/conversation-form.component';
import { MarkdownPipe } from '../chat/markdown.pipe';

@Component({
  selector: 'app-new-conversation',
  standalone: true,
  imports: [LucideAngularModule, TwangButtonComponent, ConversationFormComponent, MarkdownPipe],
  // tiled: the two panels as separate white cards with a gap, on the page background — at least 70vh
  // tall (like other screens' panels), not filling the screen; the two stretch to the same height.
  host: { '[class]': "tiled() ? 'flex gap-3 md:gap-4' : 'flex h-full min-h-0'" },
  template: `
    <!-- Left panel: agent list -->
    <div [class]="agentListClass()">
      <div class="flex min-h-10 md:min-h-16 shrink-0 items-center justify-between gap-2 border-b border-border px-2">
        <p class="text-xs font-semibold uppercase tracking-wider text-text-muted">Select Agent</p>
        <button
          class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-muted hover:text-text"
          title="Back to agents"
          (click)="cancel()"
        >
          <lucide-icon name="arrow-left" [size]="16" />
        </button>
      </div>
      <div class="flex flex-1 flex-col gap-1 overflow-y-auto p-3">
        @if (loadingAgents()) {
          <div class="flex items-center justify-center py-8">
            <lucide-icon name="loader-circle" [size]="20" class="animate-spin text-text-muted" />
          </div>
        } @else {
          @for (agent of agents(); track agent.id) {
            <button
              class="flex w-full flex-col gap-1 rounded-lg px-3 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/40"
              [class]="selectedAgent()?.id === agent.id
                ? 'bg-primary-50 ring-1 ring-primary-200'
                : 'hover:bg-surface-muted'"
              (click)="selectAgent(agent); mobileShowForm.set(true)"
            >
              <div class="flex items-center gap-2">
                <lucide-icon name="bot" [size]="14" class="shrink-0 text-primary-600" />
                <p class="text-sm font-medium text-text">{{ agent.name }}</p>
              </div>
            </button>
          }
        }
      </div>
    </div>

    <!-- Right panel -->
    <div [class]="formPanelClass()">
      <!-- Header -->
      <div class="flex min-h-10 md:min-h-16 shrink-0 items-center gap-2 border-b border-border px-2 md:px-6">
        <h2 class="flex-1 text-base font-semibold text-gray-700">New Conversation</h2>
        <button
          class="md:hidden flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-muted hover:text-text"
          title="Back to agents"
          (click)="mobileShowForm.set(false)"
        >
          <lucide-icon name="arrow-left" [size]="15" />
        </button>
      </div>

      @if (selectedAgent(); as agent) {
        <div class="flex-1 min-h-0 overflow-y-auto">
          <div class="flex min-h-full flex-col gap-6 px-2 py-2 md:px-8 md:py-4">

            <!-- Conversation section -->
            <div class="flex flex-1 flex-col border-b border-gray-400 pb-4">
              <div class="flex flex-1 flex-col gap-4">
                <app-conversation-form
                  class="flex-1"
                  [showAllFields]="showAllFields()"
                  [providers]="providers()"
                  [loadingProviders]="loadingProviders()"
                  [(title)]="title"
                  [(stream)]="stream"
                  [(strategy)]="strategy"
                  [(historyMode)]="historyMode"
                  [(maxTurns)]="maxTurns"
                  [(selectedLlmId)]="selectedLlmId"
                  [(selectedModel)]="selectedModel"
                >
                  <!-- Agent details -->
                  <div form-header class="flex min-h-48 flex-1 items-stretch gap-3 rounded-xl border border-gray-200 bg-gray-100 px-5 py-4">
                    <lucide-icon name="bot" [size]="20" class="mt-0.5 shrink-0 text-primary-600" />
                    <div class="flex min-w-0 flex-1 flex-col">
                      <p class="text-sm font-semibold text-gray-800">{{ agent.name }}</p>
                      <!-- Fills the card; scrolls inside (absolute so long text doesn't grow the row). -->
                      <div class="relative mt-0.5 min-h-32 flex-1">
                        <div class="prose prose-sm absolute inset-0 max-w-none overflow-y-auto pr-2 text-gray-700" [innerHTML]="agent.description | markdown"></div>
                      </div>
                    </div>
                  </div>
                </app-conversation-form>
              </div>
            </div>

            <!-- Error + button -->
            <div class="flex flex-col gap-3">
              @if (createError()) {
                <p class="text-sm text-danger-600">{{ createError() }}</p>
              }
              <div class="flex justify-end pr-4">
                <twang-button
                  variant="primary"
                  label="Start Conversation"
                  icon="message-square-plus"
                  [disabled]="!canCreate()"
                  [loading]="creating()"
                  (buttonClick)="create()"
                />
              </div>
            </div>

          </div>
        </div>
      } @else {
        <div class="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <lucide-icon name="bot" [size]="36" class="text-text-muted opacity-40" />
          <p class="text-sm text-text-muted">Select an agent from the list to get started.</p>
        </div>
      }
    </div>
  `,
})
export class NewConversationComponent {
  readonly showAllFields = input(true);
  /** The agent list and the form as separate white cards (tiles); bindable from route data. */
  readonly tiled = input(false);
  /** Where Cancel goes and where the new conversation opens (`<basePath>/<id>`); bindable from route data. */
  readonly basePath = input('/agents');

  private readonly agentService = inject(AgentService);
  private readonly conversationService = inject(ConversationService);
  private readonly router = inject(Router);

  protected readonly agents = signal<Agent[]>([]);
  protected readonly providers = signal<LlmProvider[]>([]);
  protected readonly loadingAgents = signal(true);
  protected readonly loadingProviders = signal(true);
  protected readonly selectedAgent = signal<Agent | null>(null);
  protected readonly selectedLlmId = signal('');
  protected readonly selectedModel = signal('');
  protected readonly title = signal('');
  protected readonly stream = signal(true);
  protected readonly strategy = signal<ConversationStrategy>('stateful');
  protected readonly historyMode = signal<HistoryMode>('trimmed');
  protected readonly maxTurns = signal<number | null>(5);
  protected readonly creating = signal(false);
  protected readonly createError = signal('');

  protected readonly mobileShowForm = signal(false);

  protected readonly agentListClass = computed(() => {
    const box = this.tiled() ? 'min-h-[70vh] overflow-hidden rounded-lg border border-border bg-white' : 'border-r border-border bg-white';
    return this.mobileShowForm()
      ? `hidden md:flex md:w-72 xl:w-80 shrink-0 flex-col ${box}`
      : `flex w-full md:w-72 xl:w-80 shrink-0 flex-col ${box}`;
  });

  protected readonly formPanelClass = computed(() => {
    const box = this.tiled() ? ' min-h-[70vh] min-w-0 overflow-hidden rounded-lg border border-border bg-white' : '';
    return (this.mobileShowForm() ? 'flex flex-1 flex-col' : 'hidden md:flex flex-1 flex-col') + box;
  });

  protected readonly canCreate = computed(() =>
    !!this.selectedAgent() && !!this.title().trim() && !!this.selectedLlmId() && !!this.selectedModel()
  );

  constructor() {
    this.agentService.getAgents().subscribe({
      next: list => {
        const data = [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        this.agents.set(data);
        this.loadingAgents.set(false);
        if (data.length && !this.selectedAgent()) {
          this.selectAgent(data[0]);
        }
      },
      error: () => this.loadingAgents.set(false),
    });
    this.agentService.getLlmProviders().subscribe({
      next: data => {
        this.providers.set(data);
        this.loadingProviders.set(false);
        if (data.length) {
          const p = data[0];
          this.selectedLlmId.set(p.id);
          this.selectedModel.set(p.default_model);
        }
      },
      error: () => this.loadingProviders.set(false),
    });
  }

  protected selectAgent(agent: Agent): void {
    this.selectedAgent.set(agent);
    this.title.set(agent.name);

    const strategy = agent.conversation?.default_strategy ?? 'stateful';
    this.strategy.set(strategy);
    this.historyMode.set(strategy === 'stateful' ? 'trimmed' : 'full');
    this.maxTurns.set(strategy === 'stateful' ? 5 : null);
  }

  protected cancel(): void {
    this.router.navigate([this.basePath()], { state: { skipRestore: true } });
  }

  protected create(): void {
    const agent = this.selectedAgent();
    const llmId = this.selectedLlmId();
    const model = this.selectedModel();
    if (!agent || !llmId || !model) return;

    const provider = this.providers().find(p => p.id === llmId);
    if (!provider) return;

    this.creating.set(true);
    this.createError.set('');

    this.conversationService.createConversation({
      conversation_type: 'agent',
      title: this.title().trim(),
      agent_id: agent.id,
      llm: provider.id,
      model,
      stream: this.stream(),
      strategy: this.strategy(),
      history_mode: this.historyMode(),
      ...(this.maxTurns() != null ? { max_turns: this.maxTurns()! } : {}),
    }).subscribe({
      next: conv => {
        this.creating.set(false);
        this.router.navigate([this.basePath(), conv.id]);
      },
      error: () => {
        this.creating.set(false);
        this.createError.set('Failed to create conversation. Please try again.');
      },
    });
  }
}
