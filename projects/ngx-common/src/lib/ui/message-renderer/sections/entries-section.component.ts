import { Component, computed, input } from '@angular/core';
import { InlineMarkdownPipe } from '../../chat/inline-markdown.pipe';
import { Entry, EntriesSection, Signal } from '../message-renderer.types';

/** Left-border colour and pill per signal; entries without a signal get a plain card. */
const SIGNAL_RGB: Partial<Record<Signal, string>> = {
    up: '21, 128, 61',
    down: '185, 28, 28',
    neutral: '156, 163, 175',
};
const NO_SIGNAL_RGB = '209, 213, 219';

/**
 * Entries: one record per card (a study, a visit, a filing) — title, an optional meta line, the
 * body (inline markdown) at full width and the source as a footer; the signal colours the card's
 * left edge. When entries carry dates they form a timeline (date on the left, a marker on the
 * line); otherwise plain stacked cards. For long text a table's columns can't hold.
 */
@Component({
    selector: 'app-entries-section',
    standalone: true,
    imports: [InlineMarkdownPipe],
    template: `
        <div class="min-w-0 rounded-xl border border-gray-200 bg-white overflow-hidden [overflow-wrap:anywhere]">
            @if (section().title) {
                <div class="px-2 md:px-6 pt-2">
                    <div class="pb-2 border-b-2 border-primary-500">
                        <h3 class="min-w-0 text-lg font-bold text-gray-800">{{ section().title }}</h3>
                    </div>
                </div>
            }
            <div class="flex min-w-0 flex-col gap-3 px-2 py-2 md:px-4 md:py-3">
                @for (entry of entries(); track $index; let last = $last) {
                    @let rgb = rgbFor(entry.signal);
                    <div class="flex min-w-0 flex-col gap-1 md:flex-row md:gap-0">
                        @if (timeline()) {
                            <span class="shrink-0 pt-3 text-xs font-semibold text-gray-700 md:w-28">{{ entry.date }}</span>
                            <div class="relative hidden w-6 shrink-0 md:block">
                                <span class="absolute left-1/2 w-px -translate-x-1/2 bg-gray-200"
                                      [class]="last ? 'top-0 h-4' : 'top-0 -bottom-3'"></span>
                                <span class="absolute left-1/2 top-3 h-3 w-3 -translate-x-1/2 rounded-full border-2 bg-white"
                                      [style.border-color]="'rgb(' + rgb + ')'"></span>
                            </div>
                        }
                        <div class="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-4 py-3"
                             [style.border-left]="'4px solid rgb(' + rgb + ')'">
                            <h4 class="min-w-0 font-semibold leading-snug text-gray-900" style="font-size: 16px">{{ entry.title }}</h4>
                            @if (!timeline() && entry.date) {
                                <p class="text-xs font-medium text-gray-500">{{ entry.date }}</p>
                            }
                            @if (entry.meta) {
                                <p class="text-xs text-gray-500">{{ entry.meta }}</p>
                            }
                            <p class="mt-1 leading-relaxed text-gray-700" style="font-size: 14px" [innerHTML]="entry.body | inlineMarkdown"></p>
                            @if (entry.source) {
                                <p class="mt-1.5 text-xs italic text-gray-500">Source: {{ entry.source }}</p>
                            }
                        </div>
                    </div>
                }
            </div>
        </div>
    `,
})
export class EntriesSectionComponent {
    section = input.required<EntriesSection>();
    protected readonly entries = computed<Entry[]>(() => this.section().data ?? []);

    /** A timeline when every entry has a date; otherwise plain cards (dates, if any, shown inside). */
    protected readonly timeline = computed(() => this.entries().length > 0 && this.entries().every(e => !!e.date));

    protected rgbFor(signal: Signal | null | undefined): string {
        return (signal && SIGNAL_RGB[signal]) || NO_SIGNAL_RGB;
    }
}
