import { Component, computed, DestroyRef, effect, inject, signal, type TemplateRef, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LucideAngularModule } from 'lucide-angular';
import { TwangButtonComponent, TwangTableComponent, type TwangTableColumn } from 'ngx-twang-ui';
import { finalize } from 'rxjs';
import { originLabel } from '../../models/origin';
import { AdminConfigService, type Schema } from '../../services/admin-config.service';
import { ADMIN_RIGHT_WIDTH } from '../admin-page/admin-layout';
import { PageBreadcrumbs } from '../breadcrumbs/page-breadcrumbs';
import { ThreePanelLayoutComponent } from '../three-panel-layout/three-panel-layout.component';
import { resolveSchemasFolder } from './schema-import';

/** Backend error text (axum returns plain strings), else a fallback. */
function errorText(err: unknown, fallback: string): string {
  const body = (err as { error?: unknown })?.error;
  return typeof body === 'string' && body.trim() ? body : fallback;
}

/** The schema document indented for reading; as stored when it doesn't parse. */
function pretty(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/**
 * Platform › Schemas: every JSON schema (`GET /platform/schemas`) in the middle, the selected one
 * with its document in the right panel. Import (page header) takes the config folder: `schemas.json`
 * plus the files its `schema_json_path` entries name, resolved like the backend's startup loader,
 * and posts the list to `/platform/schemas/import`.
 */
@Component({
  selector: 'app-schemas-page',
  standalone: true,
  imports: [LucideAngularModule, ThreePanelLayoutComponent, TwangButtonComponent, TwangTableComponent],
  template: `
    <app-three-panel-layout
      [showLeft]="false"
      [rightTitle]="selected()?.id || 'Details'"
      storageKey="platform.schemas.layout"
      [rightWidth]="rightWidth"
      panelMinHeight="min-h-[70vh]"
    >
      <div middle class="flex flex-1 flex-col overflow-hidden rounded-lg border border-border bg-white">
        <div class="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
          <span class="text-sm font-semibold text-primary-600">Schemas</span>
          <span class="rounded-full bg-primary-50 px-2 py-0.5 text-xs font-medium text-primary-700">{{ schemas().length }}</span>
          <twang-button
            class="ml-auto"
            variant="default"
            size="sm"
            icon="refresh-cw"
            ariaLabel="Refresh schemas"
            title="Refresh schemas"
            [loading]="loading()"
            [disabled]="loading()"
            (buttonClick)="load()"
          />
        </div>
        @if (importError()) {
          <div class="flex shrink-0 items-start gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700">
            <lucide-icon name="circle-alert" [size]="14" class="mt-0.5 shrink-0" />
            <span class="min-w-0 flex-1 break-words">{{ importError() }}</span>
            <button type="button" class="shrink-0 opacity-70 hover:opacity-100" aria-label="Dismiss" (click)="importError.set(null)">
              <lucide-icon name="x" [size]="14" />
            </button>
          </div>
        }
        <div class="flex min-h-0 flex-1 flex-col">
          @if (error()) {
            <div class="flex flex-1 items-center justify-center p-8 text-sm text-red-600">{{ error() }}</div>
          } @else {
            <twang-table
              [rows]="schemas()"
              [columns]="columns"
              [loading]="loading()"
              [fillContainerWidth]="true"
              [onRowClick]="onRowClick"
              [rowClass]="rowClass"
              initialSortKey="id"
              initialSortDir="asc"
              tableMinWidthClass="min-w-[760px]"
              emptyMessage="No schemas yet — use Import to load a config folder."
            />
          }
        </div>
      </div>

      <div right class="flex min-h-0 flex-1 flex-col gap-4 p-4 text-sm">
        @if (selected(); as s) {
          <dl class="grid shrink-0 grid-cols-[6rem_1fr] gap-x-3 gap-y-2">
            <dt class="text-xs text-text-muted">ID</dt>
            <dd class="break-all font-mono text-xs">{{ s.id }}</dd>
            <dt class="text-xs text-text-muted">Name</dt>
            <dd>{{ s.name }}</dd>
            <dt class="text-xs text-text-muted">Status</dt>
            <dd [class.text-red-600]="!s.enabled">{{ s.enabled ? 'Enabled' : 'Disabled' }}</dd>
            <dt class="text-xs text-text-muted">Origin</dt>
            <dd>{{ originLabel(s.origin) }}</dd>
          </dl>
          <section class="flex shrink-0 flex-col gap-2 border-t border-border pt-4">
            <span class="text-xs font-semibold uppercase tracking-wider text-primary-600">Description</span>
            <p class="whitespace-pre-wrap">{{ s.description || 'None.' }}</p>
          </section>
          <!-- The document takes what's left and scrolls inside; its text is absolutely positioned so a long schema can't grow the panel. -->
          <section class="flex min-h-48 flex-1 flex-col gap-2 border-t border-border pt-4">
            <span class="text-xs font-semibold uppercase tracking-wider text-primary-600">Schema</span>
            <div class="relative min-h-0 flex-1">
              <pre class="absolute inset-0 overflow-auto rounded-md border border-border bg-surface-muted p-3 font-mono text-xs leading-relaxed">{{ document() }}</pre>
            </div>
          </section>
        } @else {
          <p class="text-text-muted">Select a schema to see its details.</p>
        }
      </div>
    </app-three-panel-layout>

    <!-- Rendered in the page header (right side) via PageBreadcrumbs.actions. -->
    <ng-template #headerActions>
      <input #importFolder type="file" webkitdirectory class="hidden" (change)="importFrom(importFolder)" />
      <twang-button
        variant="primary"
        size="sm"
        icon="folder-open"
        label="Import"
        title="Import schemas from a config folder: schemas.json plus the files its schema_json_path entries name"
        [loading]="importing()"
        [disabled]="importing()"
        (buttonClick)="importFolder.click()"
      />
    </ng-template>
  `,
})
export class SchemasPageComponent {
  private readonly configService = inject(AdminConfigService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly headerActions = viewChild<TemplateRef<unknown>>('headerActions');

  protected readonly rightWidth = ADMIN_RIGHT_WIDTH;
  protected readonly originLabel = originLabel;

  protected readonly schemas = signal<Schema[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly importing = signal(false);
  protected readonly importError = signal<string | null>(null);

  protected readonly selectedId = signal<string | null>(null);
  protected readonly selected = computed(() => this.schemas().find(s => s.id === this.selectedId()) ?? null);
  protected readonly document = computed(() => pretty(this.selected()?.schema_json ?? ''));

  protected readonly onRowClick = (row: Schema) => this.selectedId.set(row.id);
  protected readonly rowClass = (row: Schema) => [row.id === this.selectedId() ? 'bg-primary-50' : '', row.enabled ? '' : 'opacity-60'].join(' ');

  protected readonly columns: TwangTableColumn<Schema>[] = [
    { id: 'id', header: 'ID', align: 'left', sortable: true, width: '320px', cellTruncate: true, value: s => s.id },
    { id: 'name', header: 'Name', align: 'left', sortable: true, fillRemaining: true, minWidth: '240px', cellTruncate: true, value: s => s.name },
    { id: 'enabled', header: 'Status', align: 'left', sortable: true, width: '100px', value: s => (s.enabled ? 'Enabled' : 'Disabled') },
    { id: 'origin', header: 'Origin', align: 'left', sortable: true, width: '110px', value: s => originLabel(s.origin) },
  ];

  constructor() {
    const breadcrumbs = inject(PageBreadcrumbs);
    effect(() => breadcrumbs.actions.set(this.headerActions() ?? null));
    // Only drop our actions (not the crumbs): the next page may already have set its own.
    this.destroyRef.onDestroy(() => {
      if (breadcrumbs.actions() === this.headerActions()) breadcrumbs.actions.set(null);
    });
    this.load();
  }

  protected load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.configService
      .getSchemas()
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: schemas => {
          this.schemas.set(schemas);
          if (this.selected()) return;
          this.selectedId.set([...schemas].sort((a, b) => a.id.localeCompare(b.id))[0]?.id ?? null);
        },
        error: err => {
          console.error('Failed to load schemas', err);
          this.error.set(errorText(err, 'Failed to load schemas.'));
        },
      });
  }

  /** Import the picked config folder (`POST /platform/schemas/import`), then reload. */
  protected importFrom(input: HTMLInputElement): void {
    const files = [...(input.files ?? [])];
    input.value = ''; // so choosing the same folder again still fires (change)
    if (!files.length) return;
    const folder = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split('/')[0] || 'the folder';
    this.importError.set(null);
    this.importing.set(true);
    resolveSchemasFolder(files)
      .then(resolved => {
        if (typeof resolved === 'string') {
          this.importing.set(false);
          this.importError.set(`Couldn't import ${folder}: ${resolved}`);
          return;
        }
        this.configService
          .importSchemas(resolved)
          .pipe(
            finalize(() => this.importing.set(false)),
            takeUntilDestroyed(this.destroyRef),
          )
          .subscribe({
            next: () => this.load(),
            error: err => {
              console.error('Failed to import schemas', err);
              this.importError.set(errorText(err, 'Failed to import schemas.'));
            },
          });
      })
      .catch(err => {
        console.error('Failed to read schemas folder', err);
        this.importing.set(false);
        this.importError.set(`Couldn't read ${folder}.`);
      });
  }
}
