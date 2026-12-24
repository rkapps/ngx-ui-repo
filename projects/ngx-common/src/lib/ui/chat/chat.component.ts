import { Component, computed, input, output } from '@angular/core';
import { ChatMessage } from './chat-message';
import { ChatMessagesComponent } from './chat-messages.component';
import { ChatPromptComponent } from './chat-prompt.component';

/**
 * Self-contained chat widget: message thread docked above a bottom prompt bar.
 * For layouts that need the thread and prompt bar in separate places (e.g. a
 * dedicated panel), use `ngx-chat-messages` and `ngx-chat-prompt` directly instead.
 */
@Component({
  selector: 'ngx-chat',
  standalone: true,
  imports: [ChatMessagesComponent, ChatPromptComponent],
  template: `
    <div [class]="rootClasses()">
      <ngx-chat-messages
        [class]="fillViewport() ? '' : 'min-h-0 flex-1'"
        [messages]="messages()"
        [loading]="loading()"
        [status]="status()"
        [statusBusy]="statusBusy()"
        [errorAgents]="errorAgents()"
        [errorMessage]="errorMessage()"
        [autoScrollOnLoad]="autoScrollOnLoad()"
        [fillViewport]="fillViewport()"
      />
      <ngx-chat-prompt
        [clearTrigger]="clearTrigger()"
        [defaultPrompts]="defaultPrompts()"
        [suggestedPrompts]="suggestedPrompts()"
        [historyKey]="promptHistoryKey()"
        [hasHistory]="hasHistory()"
        [restorePrompt]="restorePrompt()"
        [background]="promptBackground()"
        [generating]="generating()"
        (send)="send.emit($event)"
        (stop)="stop.emit()"
        (activeTabLabel)="activeTabLabel.emit($event)"
      />
    </div>
  `,
})
export class ChatComponent {
  readonly messages = input<ChatMessage[]>([]);
  readonly loading = input(false);
  readonly status = input('');
  /** See `ngx-chat-messages`: spinner while true, a check mark once done. */
  readonly statusBusy = input(true);
  readonly errorAgents = input<string[]>([]);
  readonly errorMessage = input<string | null>(null);
  readonly autoScrollOnLoad = input(true);
  readonly clearTrigger = input<number>(0);
  readonly defaultPrompts = input<string[]>([]);
  readonly suggestedPrompts = input<string[]>([]);
  /** Keeps a separate "Last prompts" list per key (e.g. the agent id); see `ngx-chat-prompt`'s `historyKey`. */
  readonly promptHistoryKey = input('');
  readonly hasHistory = input(false);
  readonly restorePrompt = input('');
  /** Tailwind background class for the prompt bar's own container (e.g. `bg-gray-50`). */
  readonly promptBackground = input('bg-white');
  /**
   * `false` (default) — bounded to the parent's height (`h-full`); the message thread
   * scrolls internally. Use in a fixed-height container (e.g. an app shell content pane).
   * `true` — grows to its natural content height instead of `h-full`, so an ancestor's own
   * `overflow-y-auto` wrapper scrolls it (and the sticky prompt binds to that ancestor).
   * Use when this sits inside a scrollable wrapper with no bounded height of its own — but
   * note that's rarely the *browser viewport* itself (most app shells fix a header/footer
   * and scroll an inner pane instead), so despite the name this should NOT use a
   * viewport-relative unit like `min-h-screen`: that forces the thread to be at least a full
   * screen tall even when the actual scrollable ancestor is shorter than the viewport (e.g.
   * a shell with its own header/footer), leaving a stretch of empty space below the prompt.
   */
  readonly fillViewport = input(false);
  /** Shows a stop button in the prompt bar in place of send while a response is streaming in. */
  readonly generating = input(false);
  readonly send = output<string>();
  readonly stop = output<void>();
  /** Emits the active prompt tab's label (e.g. "Default prompts") whenever it changes. */
  readonly activeTabLabel = output<string>();

  protected readonly rootClasses = computed(() =>
    this.fillViewport() ? 'flex flex-col' : 'flex h-full flex-col'
  );
}
