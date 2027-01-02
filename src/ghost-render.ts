import { z } from "zod";
import { SENT_PLACES } from "./ai-credit.js";
import { firstPersonWarning } from "./first-person.js";
import { ghostBodySha256, ghostPostDetails, type GhostRenderOptions, renderGhostBody } from "./ghost-publish.js";
import { firstTextDifference, visibleText } from "./ghost-rerender.js";

/**
 * A finished Ghost post, for an application that publishes to a Ghost site of its own. Nothing here knows of any site:
 * no Ghost is asked, and no address or key is needed.
 */

/** A source, with all that changes how it renders. */
export interface GhostSource extends Omit<GhostRenderOptions, "bibliography"> {
  markdown: string;
}

/** The same, as an application sends it. */
export const SENT_SOURCE = z.strictObject({
  markdown: z.string().min(1),
  stage: z.enum(["final", "draft"]).optional(),
  csl: z.string().optional(),
  bibtex_content: z.string().optional(),
  credit: z.strictObject({ provenance: z.record(z.string(), z.unknown()), ...SENT_PLACES }).optional(),
});
export const asSource = ({ bibtex_content, ...rest }: z.infer<typeof SENT_SOURCE>): GhostSource => ({ ...rest, bibtexContent: bibtex_content });

/**
 * `live` is the version that the published post has, and the text it was published with. When that version comes out in
 * other words now, the post will change where the new version didn't, because of the renderer or of something that it
 * looked up.
 */
export async function renderGhostPost({ version, live, env = process.env }: { version: GhostSource; live?: { version: GhostSource; markdown: string }; env?: NodeJS.ProcessEnv }) {
  // Before rendering, which takes longer: a source without a title is refused here.
  const { title, slug, excerpt, tags, setTags, warnings } = ghostPostDetails(version.markdown);
  const { artifact, rendered } = await renderGhostBody({ ...version, env });
  const firstPerson = firstPersonWarning(version.markdown, { stage: version.stage, credit: version.credit, title, excerpt });
  return {
    title,
    /** The title as an address, by which to find a post that Ghost may have already. Ghost makes the real one. */
    slug,
    /** Null for each that the source doesn't give, so that what the post has can stay. */
    excerpt: excerpt ?? null,
    tags: setTags ? tags : null,
    /** Who the version's credit names; null without one. */
    credit: rendered.ai_disclosure.summary ?? null,
    /** The content of the post's one Markdown card. */
    markdown: artifact.content,
    rendered_sha256: ghostBodySha256(artifact.content),
    changes_elsewhere: live ? firstTextDifference(visibleText(live.markdown), visibleText((await renderGhostBody({ ...live.version, env })).artifact.content)) : null,
    warnings: [...warnings, ...artifact.warnings, ...(firstPerson ? [firstPerson] : [])],
  };
}
