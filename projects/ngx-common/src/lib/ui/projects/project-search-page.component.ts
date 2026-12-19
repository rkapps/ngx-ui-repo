import { Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { LucideAngularModule } from 'lucide-angular';
import { TwangButtonComponent, TwangInputComponent } from 'ngx-twang-ui';
import { finalize, type Subscription } from 'rxjs';
import { type Project, type ProjectFile, type ProjectSearchResult, ProjectService } from '../../services/project.service';
import { PageBreadcrumbs } from '../breadcrumbs/page-breadcrumbs';
import { errorText } from './project-utils';

/**
 * Search a project's indexed files (`/projects/:id/search`, a child of the files page):
 * `POST /projects/{id}/search` over every indexed file. The query and Top K sit above the results;
 * each result expands to its chunk text.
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
        <div class="flex items-end gap-3">
          <div class="flex min-w-0 flex-1 flex-col gap-1.5">
            <label class="text-xs font-medium text-text-muted">Query</label>
            <twang-input placeholder="What are you looking for?" [ngModel]="query()" (ngModelChange)="query.set($event)" (keydown.enter)="search()" />
          </div>
          <div class="flex w-24 shrink-0 flex-col gap-1.5">
            <label class="text-xs font-medium text-text-muted">Top K</label>
            <twang-input type="number" min="1" step="1" placeholder="5" [ngModel]="topK()" (ngModelChange)="topK.set('' + ($event ?? ''))" />
          </div>
          <twang-button
            variant="primary"
            icon="search"
            label="Search"
            [loading]="searching()"
            [disabled]="searching() || !query().trim() || !indexed().length"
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

      <div class="min-h-0 flex-1 overflow-y-auto p-4">
        @if (results(); as list) {
          <p class="mb-2 text-xs text-text-muted">{{ list.length }} result{{ list.length === 1 ? '' : 's' }}</p>
          @if (list.length) {
            <ol class="flex flex-col gap-2">
              @for (r of list; track r.chunk_id; let i = $index) {
                @let open = expanded().has(r.chunk_id);
                <li class="overflow-hidden rounded-md border border-border">
                  <button
                    type="button"
                    class="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-surface-muted"
                    [class.bg-surface-muted]="open"
                    [attr.aria-expanded]="open"
                    (click)="toggle(r.chunk_id)"
                  >
                    <lucide-icon name="chevron-right" [size]="14" class="shrink-0 text-text-muted transition-transform" [class.rotate-90]="open" />
                    <span class="shrink-0 tabular-nums text-text-muted">{{ i + 1 }}.</span>
                    <span class="min-w-0 flex-1 truncate">
                      <span class="font-medium" [title]="r.file_name">{{ r.file_name }}</span>
                      <span class="text-text-muted"> · p{{ r.page }} · #{{ r.seq }}</span>
                    </span>
                    <span class="shrink-0 rounded bg-primary-50 px-1.5 py-0.5 font-mono tabular-nums text-primary-700" title="Cosine similarity">
                      {{ r.score.toFixed(3) }}
                    </span>
                  </button>
                  @if (open) {
                    <p class="whitespace-pre-wrap border-t border-border px-3 py-2 text-xs leading-relaxed text-text">{{ r.text }}</p>
                  }
                </li>
              }
            </ol>
          } @else {
            <p class="text-text-muted">No matches.</p>
          }
        } @else {
          <p class="text-text-muted">Search the project's indexed files.</p>
        }
      </div>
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
  protected readonly searching = signal(false);
  protected readonly searchError = signal<string | null>(null);
  /** Null until a search has run. */
  protected readonly results = signal<ProjectSearchResult[] | null>(null);
  /** Results (by chunk id) whose text is shown; every new search starts all collapsed. */
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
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

  protected toggle(chunkId: string): void {
    const next = new Set(this.expanded());
    if (next.has(chunkId)) next.delete(chunkId);
    else next.add(chunkId);
    this.expanded.set(next);
  }

  protected search(): void {
    const q = this.query().trim();
    if (!q || !this.indexed().length) return;
    const k = this.topK().trim();
    const topK = /^\d+$/.test(k) && Number(k) > 0 ? Number(k) : null;
    this.searchSub?.unsubscribe();
    this.searching.set(true);
    this.searchError.set(null);
    this.searchSub = this.projectService
      .searchProject(this.id(), this.indexed().map(f => f.id), q, topK)
      .pipe(finalize(() => this.searching.set(false)))
      .subscribe({
        next: results => {
          this.expanded.set(new Set());
          this.results.set([...results].sort((a, b) => b.score - a.score));
        },
        error: err => {
          console.error('Project search failed', err);
          this.results.set(null);
          this.searchError.set(errorText(err, 'Search failed.'));
        },
      });
  }
}
