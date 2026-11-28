/** One row of `GET /api/tools/toolsets` as Hermes sends it (hermes_cli/web_routers/tools.py:224-271). */
export interface ToolsetRow {
  readonly name: string
  readonly enabled: boolean
  readonly [field: string]: unknown
}

export const isToolsetRows = (value: unknown): value is readonly ToolsetRow[] =>
  Array.isArray(value) && value.every(row => typeof row === 'object' && row !== null && !Array.isArray(row) && typeof row.name === 'string' && row.name !== '' && typeof row.enabled === 'boolean')
