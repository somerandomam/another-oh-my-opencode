import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Skill } from "@opencode/plugin"

// OpenCode 2 port of OmO 5.1.101 packages/shared-skills/skills/ulw-plan
// (f266518aa656bc0cd2ba5bf1bcfa2a673f36d94e). Both the native inventory
// and the planner fallback read this same relocated, self-contained resource.
const url = new URL("./planning-skill/SKILL.md", import.meta.url)
const source = readFileSync(url, "utf8")
export const PLANNING_WORKFLOW = source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim()

export const planningSkill: Skill.Info = {
  id: Skill.ID.make("ulw-plan"),
  name: Skill.Name.make("ulw-plan"),
  description:
    "Write one decision-complete work plan after explicit approval. Planning only; never implements.",
  autoinvoke: false,
  path: Skill.Info.fields.path.make(fileURLToPath(url)),
  content: PLANNING_WORKFLOW,
}
