import { afterNextRender, Component, computed, DestroyRef, ElementRef, inject, input, signal } from '@angular/core';
import { JsonPipe } from '@angular/common';
import { LucideAngularModule } from 'lucide-angular';
import { formatLooseJson, parseJsonContent } from '../../models/turn-execution';
import { MarkdownPipe } from '../chat/markdown.pipe';
import { ConsumerBuzzSection, RatingsSection, Section, SectionSize, StructuredResponse } from './message-renderer.types';
import { ContextSectionComponent } from './sections/context-section.component';
import { MetricCardsSectionComponent } from './sections/metric-cards-section.component';
import { BarChartSectionComponent } from './sections/bar-chart-section.component';
import { LineChartSectionComponent } from './sections/line-chart-section.component';
import { normalizeRows, TableSectionComponent, tableCsv } from './sections/table-section.component';
import { InsightCardsSectionComponent } from './sections/insight-cards-section.component';
import { EntriesSectionComponent } from './sections/entries-section.component';
import { EconomicSignalsSectionComponent } from './sections/economic-signals-section.component';
import { ConsumerBuzzSectionComponent } from './sections/consumer-buzz-section.component';
import { PositioningSectionComponent } from './sections/positioning-section.component';
import { PriceTargetsSectionComponent } from './sections/price-targets-section.component';
import { ProfilesSectionComponent } from './sections/profiles-section.component';
import { TargetsSectionComponent } from './sections/targets-section.component';
import { displayValue, formatReportNumber, ratingFill, ratingScore, targetChangePct } from './report-format';

/** `price_targets` and its rustic-report successor `targets`: a narrow list kept to the right of a pair. */
/** Section types that always take a whole row: summaries, metric cards and entries. */
const isFullRow = (s: Section): boolean => s.type === 'context' || s.type === 'metric_cards' || s.type === 'entries';

const isTargets = (s: Section) => s.type === 'price_targets' || s.type === 'targets';

/** rustic-report's computed width; null/absent on older reports, which size by content here instead. */
const sizeOf = (s: Section): SectionSize | null => {
    const size = (s as { size?: unknown }).size;
    return size === 'full' || size === 'half' ? size : null;
};

type SectionRow = { sections: Section[]; paired: boolean };

/** Gap between a paired row's columns (`gap-4`). */
const ROW_GAP_PX = 16;
/** Estimated room a table needs: its label column, then each value column, plus the card's padding. */
const TABLE_LABEL_COL_PX = 200;
const TABLE_VALUE_COL_PX = 110;
const TABLE_CHROME_PX = 48;
/** The width a table needs to show every column without scrolling (estimate). */
const tableMinWidth = (headers: number) => TABLE_CHROME_PX + TABLE_LABEL_COL_PX + Math.max(0, headers - 1) * TABLE_VALUE_COL_PX;

const nonEmpty = (list: unknown[] | null | undefined) => !!list?.length;

/** False for a section with no data to draw — an empty card list, a table with no rows, blank text. */
function hasContent(s: Section): boolean {
    switch (s.type) {
        case 'context':
            return !!s.content?.trim();
        case 'table':
            return nonEmpty(s.rows) || nonEmpty(s.totals);
        case 'technicals':
            return nonEmpty(s.rows);
        case 'line_chart':
            return nonEmpty(s.data) || nonEmpty(s.series);
        case 'consumer_buzz':
            return nonEmpty(s.sentiment);
        default:
            return 'data' in s ? nonEmpty((s as { data?: unknown[] }).data) : true;
    }
}

@Component({
    selector: 'app-message-renderer',
    standalone: true,
    imports: [
        JsonPipe,
        LucideAngularModule,
        MarkdownPipe,
        ContextSectionComponent,
        MetricCardsSectionComponent,
        BarChartSectionComponent,
        LineChartSectionComponent,
        TableSectionComponent,
        InsightCardsSectionComponent,
        EntriesSectionComponent,
        EconomicSignalsSectionComponent,
        ConsumerBuzzSectionComponent,
        PositioningSectionComponent,
        PriceTargetsSectionComponent,
        ProfilesSectionComponent,
        TargetsSectionComponent,
    ],
    templateUrl: './message-renderer.component.html',
    host: { class: 'block' },
})
export class MessageRendererComponent {
    /** The renderer's own width (not the window's): side panels take part of the screen. 0 until measured. */
    private readonly width = signal(0);

    constructor() {
        const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
        const destroyRef = inject(DestroyRef);
        afterNextRender(() => {
            if (typeof ResizeObserver === 'undefined') return;
            const observer = new ResizeObserver(() => this.width.set(host.clientWidth));
            observer.observe(host);
            this.width.set(host.clientWidth);
            destroyRef.onDestroy(() => observer.disconnect());
        });
    }

    content = input.required<string>();

    /** JSON without sections (e.g. a data agent's output), pretty-printed — best-effort indentation if it doesn't parse (truncated/streaming). */
    protected readonly formattedJson = computed(() => {
        const value = parseJsonContent(this.content());
        return value !== undefined ? JSON.stringify(value, null, 2) : formatLooseJson(this.content());
    });

    protected readonly copiedSection = signal<unknown>(null);

    /** `ratings` drawn with the `consumer_buzz` gauges; cached per section so the input stays stable. */
    private readonly buzzCache = new WeakMap<RatingsSection, ConsumerBuzzSection>();
    protected ratingsAsBuzz(section: RatingsSection): ConsumerBuzzSection {
        let buzz = this.buzzCache.get(section);
        if (!buzz) {
            buzz = {
                type: 'consumer_buzz',
                title: section.title,
                group: section.group,
                sentiment: (section.data ?? []).map(r => ({
                    source: r.source,
                    rating: ratingScore(r),
                    max_rating: String(r.max_rating),
                    fill: ratingFill(r),
                    signal: r.signal,
                    theme: r.theme,
                })),
                related_searches: section.related,
            };
            this.buzzCache.set(section, buzz);
        }
        return buzz;
    }

    protected copySection(section: unknown): void {
        const text = this.formatSection(section as Section);
        navigator.clipboard.writeText(text).then(() => {
            this.copiedSection.set(section);
            setTimeout(() => this.copiedSection.set(null), 2000);
        });
    }

    protected rowGridClass(row: SectionRow): string {
        if (!row.paired) return '';
        // rustic-report sizes its sections: halves share a row, fulls span it.
        if (row.sections.some(s => sizeOf(s))) return 'grid grid-cols-1 2xl:grid-cols-2 gap-4 items-start';
        if (row.sections.length === 2) {
            // Give insight_cards more width than a single paired sibling — it holds denser, more valuable content.
            const insightIdx = row.sections.findIndex(s => s.type === 'insight_cards');
            if (insightIdx !== -1) {
                const cols = insightIdx === 0 ? '2xl:grid-cols-[2fr_1fr]' : '2xl:grid-cols-[1fr_2fr]';
                return `grid grid-cols-1 ${cols} gap-4 items-start`;
            }
            // context is a text summary — give its paired result section (chart/table/etc.) 2/3
            // of the row and leave context 1/3. Unlike the other paired cases, this one stays
            // split from `md` — context reads fine narrow, and stacking it full-width above/below
            // its result wastes more space than it gains.
            const contextIdx = row.sections.findIndex(s => s.type === 'context');
            if (contextIdx !== -1) {
                const cols = contextIdx === 0 ? 'md:grid-cols-[1fr_2fr]' : 'md:grid-cols-[2fr_1fr]';
                return `grid grid-cols-1 ${cols} gap-4 items-start`;
            }
        }
        // price_targets / targets is a narrow list — cap its width instead of flexing with the row (whatever
        // count that row has), and let the rest of the sections share the remaining space evenly.
        const targetsIdx = row.sections.findIndex(isTargets);
        if (targetsIdx !== -1) {
            const cols = this.priceTargetsCols(targetsIdx, row.sections.length);
            if (cols) return `grid grid-cols-1 ${cols} gap-4 items-start`;
        }
        // At most two columns: tables and charts are too dense to read three across.
        return 'grid grid-cols-1 2xl:grid-cols-2 gap-4 items-start';
    }

    // Enumerate complete class strings (rather than building the arbitrary value at runtime) so
    // Tailwind's JIT scanner — which only recognizes literal occurrences in source — includes them.
    // A row of 2 pairs at `2xl`, same as the other paired-type rules above (context excepted). A
    // row of 3+ instead matches the generic multi-section threshold (2xl:grid-cols-2, only going
    // to full width at 4xl) — otherwise price_targets' capped column would cram every sibling onto
    // one row as soon as the viewport passes 2xl, however many of them there are.
    private priceTargetsCols(idx: number, len: number): string {
        const templates: Record<string, string> = {
            '2:0': '2xl:grid-cols-[minmax(0,25rem)_1fr]',
            '2:1': '2xl:grid-cols-[1fr_minmax(0,25rem)]',
            '3:0': '2xl:grid-cols-2 4xl:grid-cols-[minmax(0,25rem)_1fr_1fr]',
            '3:1': '2xl:grid-cols-2 4xl:grid-cols-[1fr_minmax(0,25rem)_1fr]',
            '3:2': '2xl:grid-cols-2 4xl:grid-cols-[1fr_1fr_minmax(0,25rem)]',
            '4:0': '2xl:grid-cols-2 4xl:grid-cols-[minmax(0,25rem)_1fr_1fr_1fr]',
            '4:1': '2xl:grid-cols-2 4xl:grid-cols-[1fr_minmax(0,25rem)_1fr_1fr]',
            '4:2': '2xl:grid-cols-2 4xl:grid-cols-[1fr_1fr_minmax(0,25rem)_1fr]',
            '4:3': '2xl:grid-cols-2 4xl:grid-cols-[1fr_1fr_1fr_minmax(0,25rem)]',
        };
        return templates[`${len}:${idx}`] ?? '';
    }

    // A table/chart/positioning comparing enough things is too dense to squeeze into a shared
    // column — let it span the full row (and therefore take its own row, since siblings flow
    // around a full-span item) until there's enough room, then fold back into the row's normal
    // split. There's more room at 3xl than at 2xl, so the "too dense" bar is higher there: a
    // moderately wide section only needs the full row below 3xl (tier 1), a very wide one needs
    // it all the way to 4xl (tier 2), and an extremely wide one (10+ table columns) needs it all
    // the way to 5xl (tier 3) — halving a 3840px row still only gives a 10-column table ~190px per
    // column, about the same per-column budget tier 2 gets at its own fold point. For charts and
    // positioning "how wide" means `data.length` (how many series/symbols are plotted) — NOT a
    // chart's `groups.length` (x-axis categories, e.g. time periods), which can be large on a
    // perfectly ordinary chart comparing just one or two things. Table's `headers` includes a
    // label column ahead of one per entity, so its thresholds sit one higher than the
    // chart/positioning ones at each tier.
    private wideTier(section: Section): 0 | 1 | 2 | 3 {
        const s = section as Section & { headers?: string[]; data?: unknown[] };
        if (s.type === 'table' || s.type === 'technicals') {
            const n = s.headers?.length ?? 0;
            return n >= 10 ? 3 : n >= 6 ? 2 : n >= 5 ? 1 : 0;
        }
        if (s.type === 'chart' || s.type === 'bar_chart' || s.type === 'line_chart' || s.type === 'positioning' || s.type === 'profiles') {
            // rustic-report bar charts: `data` rows are categories, so the series names count instead.
            const series = s.type === 'bar_chart' && !s.groups?.length ? s.series : undefined;
            const n = series?.length ? series.length : s.data?.length ?? 0;
            return n >= 5 ? 2 : n >= 4 ? 1 : 0;
        }
        return 0;
    }

    protected sectionColClass(row: SectionRow, section: Section): string {
        if (!row.paired) return '';
        // Always a row of their own, whatever their `size` or group: summaries, metric cards and entries read best full width.
        if (isFullRow(section)) return 'min-w-0 col-span-full';
        // Alone among full-row siblings (e.g. a table next to entries): nothing shares its row, so it takes all of it.
        if (row.sections.every(s => s === section || isFullRow(s))) return 'min-w-0 col-span-full';
        const size = sizeOf(section);
        if (size) return size === 'full' ? 'min-w-0 col-span-full' : 'min-w-0';
        // A table takes the full row when half of it is too narrow for all its columns.
        const headers = (section as Section & { headers?: string[] }).headers;
        if ((section.type === 'table' || section.type === 'technicals') && this.width() > 0) {
            const half = (this.width() - ROW_GAP_PX) / 2;
            return tableMinWidth(headers?.length ?? 0) > half ? 'min-w-0 col-span-full' : 'min-w-0';
        }
        const tier = this.wideTier(section);
        if (tier === 3) return 'min-w-0 col-span-full 5xl:col-span-1';
        if (tier === 2) return 'min-w-0 col-span-full 4xl:col-span-1';
        if (tier === 1) return 'min-w-0 col-span-full 3xl:col-span-1';
        return 'min-w-0';
    }

    /**
     * Rows of sections: a run of sections sharing a `group` forms one row; so do two consecutive
     * ungrouped half-width sections (rustic-report `size`).
     */
    get groupedRows(): SectionRow[] {
        const p = this.parsed;
        if (!p) return [];
        const rows: SectionRow[] = [];
        // suggested_prompts never renders here (it's shown as prompt chips elsewhere) — exclude it
        // so it can't force a real section into an unwanted paired 2-column layout with an empty sibling.
        // Sections with nothing to show (e.g. empty metric or insight cards when no data came back) are left out.
        const secs = p.sections.filter(s => s.type !== 'suggested_prompts' && hasContent(s));
        let i = 0;
        while (i < secs.length) {
            const s = secs[i] as Section & { group?: string };
            const g = s.group || '';
            const group: Section[] = [s];
            if (g) {
                while (i + group.length < secs.length) {
                    const next = secs[i + group.length] as Section & { group?: string };
                    if ((next.group || '') === g) group.push(next);
                    else break;
                }
            } else if (sizeOf(s) === 'half') {
                const next = secs[i + 1] as (Section & { group?: string }) | undefined;
                if (next && !next.group && sizeOf(next) === 'half') group.push(next);
            }
            rows.push({ sections: this.orderPairedGroup(group), paired: group.length > 1 });
            i += group.length;
        }
        return rows;
    }

    // insight_cards always lands on the left (wider) side; price_targets / targets always land on the right.
    // Sized (rustic-report) sections keep the report's order.
    private orderPairedGroup(group: Section[]): Section[] {
        if (group.length !== 2 || group.some(s => sizeOf(s))) return group;
        const insightIdx = group.findIndex(s => s.type === 'insight_cards');
        if (insightIdx === 1) return [group[1], group[0]];
        const targetsIdx = group.findIndex(isTargets);
        if (targetsIdx === 0) return [group[1], group[0]];
        return group;
    }

    private formatSection(section: Section): string {
        const lines: string[] = [];
        if (section.title) lines.push(section.title, '');

        switch (section.type) {
            case 'context':
                lines.push(section.content);
                break;
            case 'metric_cards':
                for (const card of section.data ?? []) {
                    const bench = card.benchmark ? ` (vs ${card.benchmark})` : '';
                    lines.push(`${card.label}: ${displayValue(card.value, card.format)}${bench}`);
                }
                break;
            case 'bar_chart':
            case 'line_chart':
            case 'chart': {
                // Old shape: groups + data. rustic-report: bar `series` names; line `x` labels + `series`.
                const groups = section.groups
                    ?? (section.type === 'bar_chart' ? section.series : section.type === 'line_chart' ? section.x : undefined)
                    ?? [];
                const data = section.data?.length || section.type !== 'line_chart'
                    ? section.data ?? []
                    : (section.series ?? []).map(se => ({ name: se.name, values: se.values, value: undefined }));
                for (const item of data) {
                    if (item.values?.length) {
                        const vals = groups.map((g, i) => `${g}: ${item.values![i] ?? '—'}`).join(', ');
                        lines.push(`${item.name} — ${vals}`);
                    } else {
                        lines.push(`${item.name}: ${item.value}`);
                    }
                }
                break;
            }
            case 'table':
            case 'technicals': {
                const totals = section.type === 'table' ? section.totals ?? [] : [];
                lines.push(tableCsv(section.headers ?? [], normalizeRows([...(section.rows ?? []), ...totals], section.type === 'table' ? section.formats : undefined)));
                break;
            }
            case 'positioning':
                for (const item of section.data ?? []) {
                    lines.push(item.symbol);
                    for (const theme of item.themes ?? []) {
                        lines.push(`  ${theme.label}: ${theme.value}`);
                    }
                }
                break;
            case 'price_targets':
                for (const item of section.data ?? []) {
                    const num = (v: unknown) => { const n = typeof v === 'number' ? v : parseFloat(String(v)); return isNaN(n) ? 0 : n; };
                    const upside = num(item.upside);
                    const sign = upside >= 0 ? '+' : '';
                    lines.push(`${item.symbol}: $${num(item.current).toFixed(2)} -> $${num(item.target).toFixed(2)} (${sign}${upside.toFixed(1)}%)${item.consensus ? ` — ${item.consensus}` : ''}`);
                }
                break;
            case 'profiles':
                for (const profile of section.data ?? []) {
                    lines.push(profile.subject);
                    for (const item of profile.items ?? []) {
                        lines.push(`  ${item.label}: ${item.value}`);
                    }
                }
                break;
            case 'targets':
                for (const item of section.data ?? []) {
                    const change = targetChangePct(item);
                    const pct = change === null ? '' : ` (${change >= 0 ? '+' : ''}${change.toFixed(1)}%)`;
                    const fmt = (v: number) => formatReportNumber(v, section.format);
                    lines.push(`${item.subject}: ${fmt(item.current)} -> ${fmt(item.target)}${pct}${item.label ? ` — ${item.label}` : ''}`);
                }
                break;
            case 'ratings':
                for (const r of section.data ?? []) {
                    lines.push(`${r.source}: ${ratingScore(r)}/${r.max_rating}${r.theme ? ` — ${r.theme}` : ''}`);
                }
                if (section.related?.length) {
                    lines.push('', 'Related: ' + section.related.join(', '));
                }
                break;
            case 'insight_cards':
                for (const [i, card] of (section.data ?? []).entries()) {
                    const tag = card.signal === 'up' ? '[POSITIVE] ' : card.signal === 'down' ? '[RISK] ' : card.signal === 'neutral' ? '[WATCH] ' : '';
                    lines.push(`${tag}${card.number ?? i + 1}. ${card.title}`);
                    lines.push(`   ${card.evidence}`);
                    if (card.source) lines.push(`   Source: ${card.source}`);
                    lines.push('');
                }
                break;
            case 'entries':
                for (const entry of section.data ?? []) {
                    lines.push([entry.title, entry.date].filter(Boolean).join(' — '));
                    if (entry.meta) lines.push(`   ${entry.meta}`);
                    lines.push(`   ${entry.body}`);
                    if (entry.source) lines.push(`   Source: ${entry.source}`);
                    lines.push('');
                }
                break;
            case 'economic_signals':
                for (const item of section.data ?? []) {
                    const meta = [item.date, item.source].filter(Boolean).join(', ');
                    lines.push(`${item.label}: ${item.value}${meta ? ` (${meta})` : ''}`);
                }
                break;
            case 'consumer_buzz':
                for (const item of section.sentiment ?? []) {
                    lines.push(`${item.source}: ${item.rating}${item.theme ? ` — ${item.theme}` : ''}`);
                }
                if (section.related_searches?.length) {
                    lines.push('', 'Related: ' + section.related_searches.join(', '));
                }
                break;
        }
        return lines.join('\n');
    }

    get looksLikeJson(): boolean {
        const raw = this.content().trim();
        return raw.startsWith('{') || raw.startsWith('[') || raw.startsWith('```');
    }

    private cleanJson(raw: string): string {
        return raw
            .replace(/:\s*--(?=[,\}\]\s\n])/g, ': null')   // object value: "key": --
            .replace(/\[\s*--/g, '[null')                   // first array element: [--
            .replace(/,\s*--/g, ', null');                  // subsequent array elements: , --
    }

    private extractPartialSections(raw: string): StructuredResponse | null {
        const key = raw.indexOf('"sections"');
        if (key === -1) return null; // not a sectioned response (e.g. a data agent's JSON)
        const arrStart = raw.indexOf('[', key);
        if (arrStart === -1) return null;
        const sections: unknown[] = [];
        let pos = arrStart + 1;
        while (pos < raw.length) {
            while (pos < raw.length && /[\s,]/.test(raw[pos])) pos++;
            if (pos >= raw.length || raw[pos] !== '{') break;
            let depth = 0, i = pos, inStr = false, esc = false;
            for (; i < raw.length; i++) {
                const c = raw[i];
                if (esc) { esc = false; continue; }
                if (c === '\\' && inStr) { esc = true; continue; }
                if (c === '"') { inStr = !inStr; continue; }
                if (inStr) continue;
                if (c === '{') depth++;
                else if (c === '}' && --depth === 0) {
                    try { sections.push(JSON.parse(raw.slice(pos, i + 1))); } catch { /* skip individual malformed section */ }
                    pos = i + 1;
                    break;
                }
            }
            if (depth > 0) break;
        }
        return sections.length ? { sections: sections as Section[] } : null;
    }

    get parsed(): StructuredResponse | null {
        let raw = this.content().trim();
        if (raw.startsWith('```')) {
            raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        }
        if (!raw.startsWith('{')) return null;
        const cleaned = this.cleanJson(raw);
        try {
            const obj = JSON.parse(cleaned);
            return Array.isArray(obj?.sections) ? obj : null;
        } catch {
            // Full parse failed (truncated or residual syntax errors) — extract whatever sections are complete
            return this.extractPartialSections(cleaned);
        }
    }
}
