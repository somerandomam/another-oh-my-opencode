// OmO's Librarian assumes access to gh/git and a writable temporary clone.
// On 2.x the researcher is read-only. Preserve the evidence protocol, but
// plan source/history lookups around the HTTP tools actually offered.
export function adaptReadOnlyResearch(source: string): string {
  return source
    .replace(/gh clone \+ read \+ blame/g, "read immutable source and revision history")
    .replace(/gh issues\/prs \+ git log\/blame/g, "read issue, pull request and revision history")
    .replace(/you're cloning repos anyway/g, "use versioned source directly")
    .replace(
      /(### TYPE B: IMPLEMENTATION REFERENCE[\s\S]*?)\*\*Execute in sequence\*\*:[\s\S]*?(?=\n---)/,
      "$1**Execute in sequence**: identify the upstream repository and release; resolve the exact commit using an accessible upstream reference; read the source at that SHA; identify the exact line range and construct a permanent link. Parallelize independent lookups. If the available tools cannot verify the revision or lines, say so.",
    )
    .replace(
      /(### TYPE C: CONTEXT & HISTORY[\s\S]*?)\*\*Execute in parallel[^\n]*[\s\S]*?(?=\n---)/,
      "$1**Execute independent lookups in parallel**: inspect upstream issues and PRs, review the specific commit and surrounding history, then distinguish documented decisions from inference. Use read-only HTTPS resources where offered.",
    )
    .replace(
      /(?:^Tool \d+: )?(?:gh repo clone|gh api |gh search |gh issue|gh pr |git (?:log|show|blame|rev-parse))[^\n]*/gm,
      "Read the corresponding upstream source or history through offered read-only tools.",
    )
    .replace(
      /^\*\*Getting SHA\*\*:[\s\S]*?(?=\n---)/m,
      "**Getting SHA**: Resolve the commit from the upstream commit/release or a pinned local reference. Never invent a SHA or a line range.",
    )
    .replace(/^### Temp Directory[\s\S]*?(?=\n---)/m, "")
    .replace(/^- \*\*.*?\*\*: Use (?:gh CLI|git) - .*$/gm, "")
    .replace(
      /Clone repo, read source \+ README directly/g,
      "read the upstream source and README at a pinned revision",
    )
    .replace(
      /\*\*gh API rate limit\*\* - Use cloned repo in temp directory/g,
      "**Upstream rate limit** - Use an already available pinned source, or report the gap",
    )
}

export function adaptMedia(source: string, read: boolean, readsAudioVideo: boolean): string {
  const input = !read
    ? "Use a supplied attachment; this request cannot read a path."
    : readsAudioVideo
      ? "Prefer a supplied attachment. If only an explicit local media path is supplied, use the permission-checked read tool on that path."
      : "Prefer a supplied attachment. For an explicit image or PDF path, use the permission-checked read tool. It cannot open local audio or video on this host; ask for a supported attachment or transcript instead."
  const media = source
    .replace(
      /^During look_at invocations,.*$/m,
      input +
        " Do not delegate. If the content cannot be read or the model cannot interpret that format, report the limitation; never infer media content from its name.",
    )
    .replace(
      "Receive an attached file or image and a goal",
      "Receive the supplied media and a goal",
    )
    .replace("Analyze the attachment deeply", "Analyze only media you could actually inspect")
  return readsAudioVideo
    ? media
        .replace(
          "Media files that need visual or document interpretation",
          "Media files that need visual, audio, video or document interpretation",
        )
        .replace(
          "For diagrams: explain relationships, flows, architecture depicted",
          "$&\nFor audio and video: transcribe relevant speech and summarize events or scenes with timestamps",
        )
    : media
}
