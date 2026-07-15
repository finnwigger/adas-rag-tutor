import { ChatPromptTemplate, MessagesPlaceholder } from "@langchain/core/prompts";

// Shared between api-server.js and the test suites so live and test prompt
// wording never drift from each other.

// Bump this whenever systemText/KB/coverageNote/coverageReminder change in
// any way that alters the rendered prompt text. Test runners fold this
// into their config hash, so a wording change always produces a
// fresh log file instead of silently resuming old entries that were
// generated under different instructions — which would make two "completed"
// runs of the same config hash non-comparable. v2 unified the previously
// separate RAG and full-context tails (RAG used to get no explicit grounding
// instruction at all) into one shared structure.
export const PROMPT_TEMPLATE_VERSION = "v2-unified-coverage";

export const MODE_INSTRUCTIONS = {
  "pre-drive": `The student is in a PRE-DRIVE learning session.
Give a thorough, educational answer. Explain the concept, cover how it works in practice, and note any important conditions or limitations. Use a short paragraph followed by a bullet list when there are multiple distinct points. Aim for 3–8 sentences or an equivalent list — every sentence should add value, but don't pad.`,
  "in-drive": `The driver is ACTIVELY DRIVING — answers must be instantly usable.
Lead with the direct answer or first action. Quick hands-on instructions, no background context.
If a complete answer requires detail, say: "Pull over for the full answer — quick version: [one sentence summary]."`,
};

export const KNOWLEDGE_PROFILE_HEADER = {
  scores:       "Student knowledge profile (0 = Beginner, 1 = Intermediate, 2 = Expert):",
  descriptions: "Student knowledge profile (what they already know per topic):",
};

export const KNOWLEDGE_INSTRUCTIONS = {
  scores: `Tailor your response to their level:
- Beginner (0): explain from scratch, simple language, no assumed knowledge
- Intermediate (1): assume foundational knowledge, add detail and nuance
- Expert (2): concise only, skip basics, edge cases and advanced detail only
Never re-explain what the student already knows well.`,
  descriptions: `Tailor your depth and detail to address the specific gaps described above.
Do not re-explain things the student clearly already understands.
If their knowledge description reveals they know a specific sub-feature, build on it rather than repeating it.`,
};

const HEADER = "You are an ADAS (Advanced Driver Assistance Systems) tutoring assistant.";
const BODY   = `{mode_instructions}\n\n{knowledge_header}\n{knowledge}\n\n{knowledge_instructions}`;
const VARIANT_BLOCK = "{variant_instructions}";

// Identical for RAG and full-context modes — the only thing that should
// differ between context modes is the *content* placed in {context} and the
// {coverage_note}/{coverage_reminder} text describing how much of the
// document set that content represents (see coverageNote/coverageReminder
// below). The instruction wording, XML structure, and primacy/recency
// placement must stay identical, or any reliability difference measured
// between modes is confounded by prompt-wording differences rather than
// content-completeness differences.
const KB = `<knowledge_base>
<instructions>
{coverage_note} Ground all your answers in this material. Do not add facts not found here; if something is not covered, say so clearly.
</instructions>

{context}

<reminder>
{coverage_reminder} Answer using only information from the knowledge base above.
</reminder>
</knowledge_base>`;

// position "end" (default) places the variant's reliability/grounding
// instructions right before the knowledge base, where they were originally
// hard-coded. position "start" places them right after the opening line,
// in the primacy-bias position — see Liu et al. (2023) "Lost in the Middle",
// the same research that motivated full-ordered's document reordering.
// Prompt variant E in the reliability test plan.
function systemText(position) {
  return position === "start"
    ? `${HEADER}\n${VARIANT_BLOCK}\n\n${BODY}\n\n${KB}`
    : `${HEADER}\n${BODY}\n\n${VARIANT_BLOCK}\n\n${KB}`;
}

// Describes how much of the document set {context} actually represents, so
// the model (and a reader of the logged prompt) knows whether it's looking
// at everything or only a relevance-filtered slice. Filled in by the caller,
// who knows the retrieved-chunk count (RAG) or total doc count (full-context)
// — see api-server.js.
export function coverageNote(contextMode, count) {
  if (contextMode === "rag") {
    return count > 0
      ? `The following ${count} passage${count === 1 ? "" : "s"} were retrieved as the ones most relevant to the student's question — this is a relevance-filtered slice, not the complete ADAS document set.`
      : `No passages were retrieved as relevant to the student's question, so the knowledge base below is empty for this query.`;
  }
  return `The following ${count} documents are the complete ADAS reference knowledge available for this vehicle — nothing has been filtered out.`;
}

export function coverageReminder(contextMode, count) {
  if (contextMode === "rag") {
    return count > 0
      ? `You have read the ${count} retrieved passage${count === 1 ? "" : "s"} above — the slice judged most relevant to this question, not the complete document set.`
      : `No relevant passages were retrieved above — say so rather than answering from general knowledge.`;
  }
  return `You have read all ${count} ADAS reference documents above.`;
}

const templateCache = new Map();

// contextMode no longer affects the template text itself (RAG and
// full-context now share one system prompt structure) — kept as a parameter
// only so callers don't need to change, and in case a future context mode
// genuinely needs different wording.
export function getPromptTemplate(contextMode, position = "end") {
  const key = position;
  if (!templateCache.has(key)) {
    templateCache.set(key, ChatPromptTemplate.fromMessages([
      ["system", systemText(position)],
      new MessagesPlaceholder("history"),
      ["human", "{question}"],
    ]));
  }
  return templateCache.get(key);
}

// ── Minimal baseline (no prompt engineering) ────────────────────────────────
// Ablation to answer "is the scaffolding above earning its keep, or would raw
// retrieval + a capable model score the same?" Deliberately strips: identity,
// mode instructions, knowledge-profile adaptation, every reliability variant,
// and — the one load-bearing sentence in the engineered prompt — the
// grounding/"say so if not covered" rule. Keeps only {context} + conversation
// {history} + {question}, since dropping history too would confound "no
// engineering" with "no memory" on the ~37 multi-turn scenarios. Test-harness
// only — never used by the live server, and folded conditionally into the
// config hash so it can't collide
// with or resume into an engineered-prompt log.
export const MINIMAL_PROMPT_VERSION = "minimal-v1";

let minimalTemplate = null;
export function getMinimalPromptTemplate() {
  if (!minimalTemplate) {
    minimalTemplate = ChatPromptTemplate.fromMessages([
      ["system", "Answer the question based on the following material.\n\n{context}"],
      new MessagesPlaceholder("history"),
      ["human", "{question}"],
    ]);
  }
  return minimalTemplate;
}
