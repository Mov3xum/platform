import 'server-only';
import { escFilter } from '@/lib/pb-filter';

/**
 * Snapshot:ar en agents nuvarande konfiguration som en ny, oföränderlig
 * version i `tool_versions` (Fas 4 / EU AI Act art. 11 — versionerad
 * teknisk dokumentation per AI-verktyg, CLAUDE.md § 10.1). Best-effort:
 * ett versioneringsfel får aldrig blockera spara-flödet.
 */
export async function snapshotToolVersion(
  pb: import('pocketbase').default,
  toolId: string,
  tenant: string,
  userId: string
): Promise<void> {
  try {
    let nextVersion = 1;
    const latest = await pb.collection('tool_versions').getList(1, 1, {
      filter: `tool = "${escFilter(toolId)}"`,
      sort: '-version',
      fields: 'version'
    });
    if (latest.items.length > 0) {
      nextVersion = ((latest.items[0].version as number) || 0) + 1;
    }
    const tool = await pb.collection('tools').getOne(toolId);
    await pb.collection('tool_versions').create({
      tenant,
      tool: toolId,
      version: nextVersion,
      snapshot: {
        name: tool.name,
        category: tool.category,
        model: tool.model ?? null,
        prompt_template: tool.prompt_template ?? '',
        verify_rubric: tool.verify_rubric ?? '',
        web_sources: tool.web_sources ?? [],
        requires_startup: !!tool.requires_startup,
        roles_allowed: tool.roles_allowed ?? [],
        output_format: tool.output_format ?? 'markdown'
      },
      created_by: userId
    });
  } catch (err) {
    console.error('[snapshotToolVersion] failed (swallowed)', { toolId, err });
  }
}
