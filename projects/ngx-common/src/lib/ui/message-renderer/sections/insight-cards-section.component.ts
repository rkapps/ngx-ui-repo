import { Component, computed, input } from '@angular/core';
import { InlineMarkdownPipe } from '../../chat/inline-markdown.pipe';
import { InsightCard, InsightCardsSection, Signal } from '../message-renderer.types';

/** rustic-report's insight signal styles: pill label and the signal colour as RGB (for tints). */
const INSIGHT_STYLES: Partial<Record<Signal, { label: string; rgb: string }>> = {
    up:      { label: 'POSITIVE', rgb: '21, 128, 61' },   // #15803d
    down:    { label: 'RISK',     rgb: '185, 28, 28' },   // #b91c1c
    neutral: { label: 'WATCH',    rgb: '107, 114, 128' }, // #6b7280
};
/** The lead panel's tint when the top insight has no signal. */
const NEUTRAL_RGB = '107, 114, 128';
/** Display order by signal: positive, watch, risk, then insights without a signal. */
const SIGNAL_ORDER: Partial<Record<Signal, number>> = { up: 0, neutral: 1, down: 2 };
const signalRank = (signal: Signal | null | undefined) => (signal ? SIGNAL_ORDER[signal] ?? 3 : 3);

/**
 * Key insights, layout B: the first insight as a full-width lead panel tinted by its signal,
 * the rest as a two-column card grid (one column on narrow screens).
 */
@Component({
    selector: 'app-insight-cards-section',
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
                @if (lead(); as card) {
                    @let rgb = styleFor(card.signal)?.rgb ?? neutralRgb;
                    <div class="min-w-0 rounded-xl"
                         style="padding: 14px 18px"
                         [style.background-color]="'rgba(' + rgb + ', 0.07)'"
                         [style.border]="'1px solid rgba(' + rgb + ', 0.3)'">
                        <div class="flex items-center justify-between gap-3">
                            <span class="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold leading-none tracking-wide"
                                  [style.color]="'rgb(' + rgb + ')'"
                                  [style.background-color]="'rgba(' + rgb + ', 0.15)'">
                                {{ styleFor(card.signal) ? styleFor(card.signal)!.label + ' · TOP FINDING' : 'TOP FINDING' }}
                            </span>
                            @if (card.source) {
                                <span class="min-w-0 text-right text-xs italic text-gray-500">{{ card.source }}</span>
                            }
                        </div>
                        <h4 class="mt-2 font-bold text-gray-900 leading-snug" style="font-size: 22px">{{ card.title }}</h4>
                        <p class="mt-2 text-gray-600 leading-relaxed" style="font-size: 15px" [innerHTML]="card.evidence | inlineMarkdown"></p>
                    </div>
                }
                @if (rest().length) {
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                        @for (card of rest(); track $index) {
                            @let style = styleFor(card.signal);
                            <div class="flex min-w-0 flex-col rounded-xl border border-gray-200 bg-white px-4 py-3">
                                @if (style || card.source) {
                                    <div class="mb-2 flex items-center justify-between gap-3">
                                        @if (style) {
                                            <span class="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold leading-none tracking-wide"
                                                  [style.color]="'rgb(' + style.rgb + ')'"
                                                  [style.background-color]="'rgba(' + style.rgb + ', 0.15)'">{{ style.label }}</span>
                                        }
                                        @if (card.source) {
                                            <span class="ml-auto min-w-0 text-right text-xs italic text-gray-500">{{ card.source }}</span>
                                        }
                                    </div>
                                }
                                <h4 class="font-semibold text-gray-900 leading-snug" style="font-size: 16px">{{ card.title }}</h4>
                                <p class="mt-1.5 text-gray-600 leading-relaxed" style="font-size: 14px" [innerHTML]="card.evidence | inlineMarkdown"></p>
                            </div>
                        }
                    </div>
                }
            </div>
        </div>
    `,
})
export class InsightCardsSectionComponent {
    section = input.required<InsightCardsSection>();

    protected readonly neutralRgb = NEUTRAL_RGB;
    /** Positive first, then watch, then risk; unsignalled last. Stable, so each group keeps the report's order. */
    private readonly cards = computed<InsightCard[]>(() =>
        [...(this.section().data ?? [])].sort((a, b) => signalRank(a.signal) - signalRank(b.signal)),
    );
    protected readonly lead = computed(() => this.cards()[0] ?? null);
    protected readonly rest = computed(() => this.cards().slice(1));

    /** Pill and tint for a signalled insight; none for older insights without a signal. */
    protected styleFor(signal: Signal | null | undefined) {
        return signal ? INSIGHT_STYLES[signal] ?? null : null;
    }
}
