import { Component, computed, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { LucideAngularModule } from 'lucide-angular';
import { TwangButtonComponent, TwangInputComponent } from 'ngx-twang-ui';
import { finalize, type Subscription } from 'rxjs';
import { type Project, type ProjectFile, type ProjectSearchRequest, type ProjectSearchResult, ProjectService } from '../../services/project.service';
import { PageBreadcrumbs } from '../breadcrumbs/page-breadcrumbs';
import { errorText } from './project-utils';

/**
 * Search a project's indexed files (`/projects/:id/search`, a child of the files page):
 * `POST /projects/{id}/search` over every indexed file. The queries (one per line), Top K and Min
 * score sit above the results: a list on the left, the selected result's content on the right.
 */
@Component({
  selector: 'app-project-search-page',
  standalone: true,
  imports: [FormsModule, LucideAngularModule, TwangButtonComponent, TwangInputComponent],
  host: { class: 'flex min-h-[70vh] flex-col' },
  template: `
    <div class="flex flex-1 flex-col overflow-hidden rounded-lg border border-border bg-white text-sm">
      <div class="flex shrink-0 flex-col gap-3 border-b border-border p-4">
        <div class="flex items-center gap-2">
          <span class="text-sm font-semibold text-primary-600">Search</span>
          @if (project(); as p) {
            <span class="truncate text-xs text-text-muted">{{ p.name }}</span>
          }
          <span class="ml-auto text-xs text-text-muted">
            @if (filesLoading()) { Loading files… } @else { {{ indexed().length }} indexed file{{ indexed().length === 1 ? '' : 's' }} }
          </span>
        </div>
        <div class="flex flex-wrap items-start gap-3">
          <div class="flex min-w-[16rem] flex-1 flex-col gap-1.5">
            <label for="project-search-queries" class="text-xs font-medium text-text-muted">Queries (one per line)</label>
            <textarea
              id="project-search-queries"
              rows="2"
              class="w-full resize-y rounded-md border border-border bg-white px-3 py-2 text-sm text-text focus:border-primary-500 focus:outline-none"
              placeholder="What are you looking for? Shift+Enter adds another query."
              [ngModel]="query()"
              (ngModelChange)="query.set($event)"
              (keydown.enter)="onEnter($event)"
            ></textarea>
          </div>
          <div class="flex w-24 shrink-0 flex-col gap-1.5">
            <label class="text-xs font-medium text-text-muted">Top K</label>
            <twang-input type="number" min="1" step="1" placeholder="5" [ngModel]="topK()" (ngModelChange)="topK.set('' + ($event ?? ''))" />
          </div>
          <div class="flex w-28 shrink-0 flex-col gap-1.5" title="0.0 to 1.0: minimum similarity for a semantic match. Keyword matches aren't filtered.">
            <label class="text-xs font-medium text-text-muted">Min score</label>
            <twang-input type="number" min="0" max="1" step="0.05" placeholder="0.3" [ngModel]="minScore()" (ngModelChange)="minScore.set('' + ($event ?? ''))" />
            @if (minScoreInvalid()) {
              <span class="text-xs text-red-600">0.0 to 1.0</span>
            }
          </div>
          <twang-button
            class="mt-[1.375rem]"
            variant="primary"
            icon="search"
            label="Search"
            [loading]="searching()"
            [disabled]="searching() || !queries().length || minScoreInvalid() || !indexed().length"
            (buttonClick)="search()"
          />
        </div>
        @if (searchError()) {
          <div class="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700">
            <lucide-icon name="circle-alert" [size]="14" class="mt-0.5 shrink-0" />
            <span class="min-w-0 flex-1 break-words">{{ searchError() }}</span>
          </div>
        }
      </div>

      @if (results()?.length) {
        <div class="flex flex-col md:h-[65vh] md:flex-row">
          <!-- Results list -->
          <div class="flex max-h-64 shrink-0 flex-col border-b border-border md:max-h-none md:w-80 md:border-b-0 md:border-r">
            <p class="shrink-0 border-b border-border px-3 py-2 text-xs text-text-muted">{{ results()!.length }} result{{ results()!.length === 1 ? '' : 's' }}</p>
            <ol class="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
              @for (r of results(); track $index) {
                <li>
                  <button
                    type="button"
                    class="flex w-full items-start gap-2 border-l-2 px-3 py-2 text-left text-xs"
                    [class]="$index === selectedIndex() ? 'border-primary-500 bg-primary-50' : 'border-transparent hover:bg-surface-muted'"
                    [attr.aria-current]="$index === selectedIndex()"
                    (click)="selectedIndex.set($index)"
                  >
                    <span class="shrink-0 tabular-nums text-text-muted">{{ $index + 1 }}.</span>
                    <span class="min-w-0 flex-1">
                      <span class="block truncate font-medium">{{ r.heading || r.file_name }}</span>
                      <span class="block truncate text-text-muted">{{ r.heading ? r.file_name + ' · ' : '' }}p{{ r.page_number }}</span>
                    </span>
                  </button>
                </li>
              }
            </ol>
          </div>

          <!-- Selected result's content -->
          @if (selected(); as r) {
            <div class="min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
              @if (r.heading) {
                <h2 class="mb-1 text-sm font-semibold text-text">{{ r.heading }}</h2>
              }
              <p class="break-words text-xs text-text-muted">
                {{ r.file_name }} · page {{ r.page_number }}
                @if (r.document_date) { · {{ r.document_date }} }
                · <span title="Fused rank score: orders this search's results, not a similarity">score {{ r.score.toFixed(4) }}</span>
              </p>
              @if (r.file_description) {
                <p class="mt-1 break-words text-xs text-text-muted">{{ r.file_description }}</p>
              }
              <p class="mt-3 whitespace-pre-wrap break-words border-t border-border pt-3 text-sm leading-relaxed text-text">{{ r.text }}</p>
            </div>
          }
        </div>
      } @else {
        <p class="p-4 text-text-muted">{{ results() ? 'No matches.' : "Search the project's indexed files." }}</p>
      }
    </div>
  `,
})
export class ProjectSearchPageComponent {
  /** Route `:id`. */
  readonly id = input.required<string>();

  private readonly projectService = inject(ProjectService);
  private readonly breadcrumbs = inject(PageBreadcrumbs);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly project = signal<Project | null>(null);
  protected readonly indexed = signal<ProjectFile[]>([]);
  protected readonly filesLoading = signal(false);

  protected readonly query = signal('');
  protected readonly topK = signal('');
  protected readonly minScore = signal('');
  protected readonly queries = computed(() => this.query().split('\n').map(q => q.trim()).filter(Boolean));
  protected readonly minScoreInvalid = computed(() => {
    const value = this.minScore().trim();
    return value !== '' && !(Number(value) >= 0 && Number(value) <= 1);
  });
  protected readonly searching = signal(false);
  protected readonly searchError = signal<string | null>(null);
  /** Null until a search has run. */
  protected readonly results = signal<ProjectSearchResult[] | null>(null);
  /** Position in the results of the one whose content is shown; each search starts at the first. */
  protected readonly selectedIndex = signal(0);
  protected readonly selected = computed(() => this.results()?.[this.selectedIndex()] ?? null);
  private searchSub?: Subscription;

  constructor() {
    // Projects › <project> › Search, the project crumb linking back to its files.
    effect(() =>
      this.breadcrumbs.set([{ label: this.project()?.name ?? this.id(), path: ['/projects', this.id()] }, { label: 'Search' }]),
    );
    this.destroyRef.onDestroy(() => {
      this.breadcrumbs.set([]);
      this.searchSub?.unsubscribe();
    });

    effect(() => {
      const id = this.id();
      this.project.set(null);
      this.results.set(null);
      this.filesLoading.set(true);
      this.projectService
        .getProject(id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({ next: p => this.project.set(p), error: err => console.error('Failed to load project', err) });
      this.projectService
        .getProjectFiles(id)
        .pipe(
          finalize(() => this.filesLoading.set(false)),
          takeUntilDestroyed(this.destroyRef),
        )
        .subscribe({
          next: files => this.indexed.set(files.filter(f => f.status === 'indexed')),
          error: err => this.searchError.set(errorText(err, 'Failed to load files.')),
        });
    });
  }

  /** Enter searches; Shift+Enter starts another query line. */
  protected onEnter(event: Event): void {
    if ((event as KeyboardEvent).shiftKey) return;
    event.preventDefault();
    this.search();
  }

  protected search(): void {
    const queries = this.queries();
    if (!queries.length || this.minScoreInvalid() || !this.indexed().length) return;
    const k = this.topK().trim();
    const min = this.minScore().trim();
    const request: ProjectSearchRequest = { file_ids: this.indexed().map(f => f.id), queries };
    if (/^\d+$/.test(k) && Number(k) > 0) request.top_k = Number(k);
    if (min !== '') request.min_score = Number(min);
    this.searchSub?.unsubscribe();
    this.searching.set(true);
    this.searchError.set(null);
    this.searchSub = this.projectService
      .searchProject(this.id(), request)
      .pipe(finalize(() => this.searching.set(false)))
      .subscribe({
        next: results => {
          this.selectedIndex.set(0);
          this.results.set(results);
        },
        error: err => {
          console.error('Project search failed', err);
          this.results.set(null);
          this.searchError.set(errorText(err, 'Search failed.'));
        },
      });
  }
}
