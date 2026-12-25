import { describe, expect, test } from "bun:test"
import { adaptHostPrompt } from "./host-prompt-adapter"
import { renderOriginalPrompt } from "./original-prompts"

const tools = [
  "glob",
  "grep",
  "patch",
  "question",
  "read",
  "shell",
  "skill",
  "subagent",
  "webfetch",
  "websearch",
  "execute",
]
const agents = [
  "general",
  "explore",
  "oracle",
  "librarian",
  "multimodal-looker",
  "metis",
  "momus",
  "sisyphus-junior",
]
const full = { tools, agents, skills: ["ulw-plan"] }
const roles = [
  "sisyphus",
  "hephaestus",
  "atlas",
  "prometheus",
  "oracle",
  "librarian",
  "explore",
  "multimodal-looker",
  "metis",
  "momus",
  "sisyphus-junior",
]
const models = [
  "openai/gpt-6.3-astra",
  "openai/gpt-6.2-astra",
  "openai/gpt-6.1-terra",
  "openai/gpt-6-cyber",
  "openai/gpt-6-luna",
  "openai/gpt-5.5",
  "openai/gpt-5.4",
  "openai/gpt-4o",
  "anthropic/claude-opus-5-6",
  "anthropic/claude-opus-5-5",
  "anthropic/claude-sonnet-5-6",
  "google/gemini-helium",
  "google/gemini-4-argon",
  "google/gemini-4-hydrogen",
  "google/gemini-4-neon",
  "google/gemini-4-carbon",
  "google/gemini-3-pro",
  "kimi/kimi-for-coding",
  "moonshot/kimi-k3",
  "zai/glm-5",
]
// Tool, global, and parameter names of the OmO 5.x / Senpi runtime that OpenCode 2 does not provide.
const legacy =
  /\b(?:call_omo_agent|delegate_task|background_output|background_cancel|run_in_background|load_skills|subagent_type|skill_mcp|look_at|interactive_bash|apply_patch)\b|\btool\.(?:[a-z_]+|<name>)\b|`monitor`|`eval`|\bparallel\s*\(\s*thunks\s*\)|runtime's parallel helper|\bReduce in the kernel\b|\btask\(/

describe("adaptHostPrompt", () => {
  test("multimodal-looker distinguishes attachments, image/PDF paths and native audio/video reads", () => {
    const original = renderOriginalPrompt("multimodal-looker", "openai/gpt-5.4", full)!
    const render = (read: boolean, readsAudioVideo: boolean) =>
      adaptHostPrompt(
        original,
        {
          tools: read ? ["read"] : [],
          agents: [],
          skills: [],
          readsAudioVideo,
        },
        "multimodal-looker",
      )

    const attachment = render(false, true)
    expect(attachment).toContain("cannot read a path")
    expect(attachment).not.toContain("permission-checked read tool")
    const legacyRead = render(true, false)
    expect(legacyRead).toContain("image or PDF path")
    expect(legacyRead).toContain("cannot open local audio or video")
    const mediaRead = render(true, true)
    expect(mediaRead).toContain("use the permission-checked read tool")
    expect(mediaRead).not.toContain("cannot open local audio or video")
    expect(mediaRead).toMatch(/audio and video:[^\n]+timestamps/i)
  })

  test("Atlas lists audio and video only for a capable host with an eligible looker", () => {
    function lookerRow(readsAudioVideo: boolean, eligible = agents) {
      const inventory = { ...full, agents: eligible, readsAudioVideo }
      const original = renderOriginalPrompt("atlas", "openai/gpt-5.4", inventory)!
      return adaptHostPrompt(original, inventory, "atlas")
        .split("\n")
        .find(line => line.startsWith("- **`multimodal-looker`**"))
    }
    expect(lookerRow(true)).toMatch(/images, audio, video/)
    expect(lookerRow(false)).toMatch(/PDFs, images, diagrams/)
    expect(lookerRow(true, ["sisyphus-junior"])).toBeUndefined()
  })

  test("rewritten background instructions retain their Markdown list markers", () => {
    const source =
      "6. Cleanup: Cancel disposable tasks\n  * Keep IDs separate: `bg_...`\n- Collect with background task IDs\n* Always cancel individually by taskId."
    for (const offered of [tools, [...tools, "cancel"]]) {
      const body = adaptHostPrompt(source, { ...full, tools: offered })
        .split("\n")
        .slice(0, 4)
      expect(body.map(line => line.match(/^\s*(?:[-*]|\d+\.)\s+/)?.[0])).toEqual([
        "6. ",
        "  * ",
        "- ",
        offered.includes("cancel") ? "* " : undefined,
      ])
      expect(body.join("\n")).not.toMatch(/\bbg_|taskId|Cleanup:/)
    }
  })
  describe("#given a legacy delegation call and a host that offers the subagent tool", () => {
    test("#when the requested agent is registered #then the call names the native tool and that agent", () => {
      // given
      const source =
        'Run task(subagent_type="oracle", run_in_background=true, description="check", prompt="Review the design") now.'

      // when
      const adapted = adaptHostPrompt(source, full)

      // then
      expect(adapted).toContain(
        'subagent {"agent":"oracle","description":"check","prompt":"Review the design"}',
      )
      expect(adapted).not.toMatch(legacy)
    })

    test("#when the call continues an earlier child #then the native call carries a sessionID", () => {
      // given
      const source = 'task(subagent_type="explore", session_id="ses_1", prompt="Continue")'

      // when
      const adapted = adaptHostPrompt(source, full)

      // then
      expect(adapted).toContain('"sessionID"')
      expect(adapted).not.toContain("session_id")
    })

    test("#when the requested agent is not registered #then no dispatch to it is offered", () => {
      // given
      const source = 'task(subagent_type="ghost", prompt="Do it")'

      // when
      const adapted = adaptHostPrompt(source, full)

      // then
      expect(adapted).not.toContain('"agent":"ghost"')
      expect(adapted).not.toContain("subagent {")
    })

    test("#when a call selects a category #then it is routed to the registered executor", () => {
      // given
      const source = 'task(category="quick", load_skills=["ulw-plan"], prompt="Fix the typo")'

      // when
      const adapted = adaptHostPrompt(source, full)

      // then
      expect(adapted).toContain('"agent":"sisyphus-junior"')
      expect(adapted).not.toMatch(legacy)
    })
  })

  describe("#given a host request without the subagent tool", () => {
    test("#when a prompt delegates #then no native dispatch call is produced", () => {
      // given
      const source = 'task(subagent_type="oracle", prompt="Review the design")'
      const inventory = { tools: ["read", "glob", "grep"], agents: [], skills: [] }

      // when
      const adapted = adaptHostPrompt(source, inventory)

      // then
      expect(adapted).not.toContain("subagent {")
      expect(adapted).not.toMatch(legacy)
    })

    test("#when each upstream role prompt is rendered for it #then no role is shown a native dispatch call", () => {
      // given
      const inventory = { tools: ["read", "glob", "grep", "shell"], agents: [], skills: [] }

      for (const model of models)
        for (const role of roles) {
          const original = renderOriginalPrompt(role, model, { ...inventory, categories: [] })
          if (original === undefined) continue

          // when
          const adapted = adaptHostPrompt(original, inventory, role)

          // then
          expect({ role, model, dispatch: adapted.includes("subagent {") }).toEqual({
            role,
            model,
            dispatch: false,
          })
        }
    })

    test("#when Sisyphus must work locally #then continuity boilerplate is replaced by local fix guidance", () => {
      // given
      const inventory = { tools: ["read", "glob", "grep", "shell"], agents: [], skills: [] }

      for (const model of ["openai/gpt-6.2-sol", "anthropic/claude-opus-5-5"]) {
        const original = renderOriginalPrompt("sisyphus", model, { ...inventory, categories: [] })
        if (original === undefined) throw new Error("no Sisyphus prompt for " + model)

        // when
        const adapted = adaptHostPrompt(original, inventory, "sisyphus")

        // then
        expect(adapted).toContain("### Local Fixes")
        expect(adapted).toContain("Perform implementation, fixes, and verification yourself")
        expect(adapted).not.toContain("### Session Continuity")
        expect(adapted).not.toContain("continuation session ID")
        expect(adapted).not.toContain("ses_")
        expect(adapted).not.toContain("Fix type error")
        expect(adapted).toContain("### Code Changes:")
      }
    })

    test("#when Sisyphus and Hephaestus have no eligible children #then child orchestration instructions and examples are absent", () => {
      const inventory = { tools: ["read", "glob", "grep", "shell"], agents: [], skills: [] }
      const forbidden =
        /\b(?:fire|launch)\b.{0,40}\b(?:agents?|explore|librarian)\b|MUST delegate|cancel individually|host-delivered child result|continuation IDs|ses_\.\.\.|bg_\.\.\.|Delegation Prompt Structure|consult Oracle|spawn such tracks/i
      for (const role of ["sisyphus", "hephaestus"]) {
        for (const model of models) {
          const original = renderOriginalPrompt(role, model, { ...inventory, categories: [] })
          if (original === undefined) continue
          const adapted = adaptHostPrompt(original, inventory, role)
          expect({ role, model, forbidden: adapted.match(forbidden)?.[0] }).toEqual({
            role,
            model,
            forbidden: undefined,
          })
          expect(adapted).not.toContain("subagent {")
          if (original.includes("### Search Stop Conditions"))
            expect(adapted).toContain("### Search Stop Conditions")
          if (original.includes("## Failure Recovery"))
            expect(adapted).toContain("## Failure Recovery")
        }
      }
    })

    test("#when closed or non-delegating roles run without subagent or monitor #then frame dispatch and monitor tool references do not leak", () => {
      for (const role of roles) {
        const offered =
          role === "prometheus"
            ? ["read", "glob", "grep", "question", "skill", "omo_plan_write"]
            : ["oracle", "metis", "momus", "librarian", "explore", "multimodal-looker"].includes(
                  role,
                )
              ? ["read", "glob", "grep"]
              : ["read", "glob", "grep", "patch", "shell"]
        const inventory = { tools: offered, agents: [], skills: [] }
        for (const model of models) {
          const original = renderOriginalPrompt(role, model, { ...inventory, categories: [] })
          if (original === undefined) continue
          const adapted = adaptHostPrompt(original, inventory, role)
          expect({ role, model, leftover: legacy.exec(adapted)?.[0] }).toEqual({
            role,
            model,
            leftover: undefined,
          })
          expect({ role, model, tracks: adapted.includes("spawn such tracks") }).toEqual({
            role,
            model,
            tracks: false,
          })
          expect({ role, model, antiDup: adapted.includes("<Anti_Duplication>") }).toEqual({
            role,
            model,
            antiDup: false,
          })
          if (
            role === "prometheus" ||
            ["oracle", "metis", "momus", "librarian", "explore", "multimodal-looker"].includes(role)
          ) {
            expect({
              role,
              model,
              doItInstead: adapted.includes("If the message you are about to end on is a plan"),
            }).toEqual({ role, model, doItInstead: false })
            expect({
              role,
              model,
              implementDirective:
                adapted.includes('"implement"/"fix"') ||
                adapted.includes("is an instruction to do the work"),
            }).toEqual({ role, model, implementDirective: false })
          }
        }
      }
    })
  })

  describe("#given the Atlas tracking example", () => {
    const render = (model: string, tools: string[]) => {
      const inventory = { ...full, tools }
      const original = renderOriginalPrompt("atlas", model, { ...inventory, categories: [] })
      if (original === undefined) throw new Error("no Atlas prompt for " + model)
      return adaptHostPrompt(original, inventory, "atlas")
    }

    test("#when the session offers todowrite #then its example sends only native snapshot fields", () => {
      for (const model of models) {
        const prompt = render(model, [...tools, "todowrite"])
        const args = /^todowrite\(([\s\S]*?)\)$/m.exec(prompt)?.[1]
        if (!args) throw new Error("no Atlas tracking example for " + model)
        expect(JSON.parse(args)).toEqual({
          todos: [
            { content: expect.any(String), status: "in_progress" },
            { content: expect.any(String), status: "pending" },
          ],
        })
        expect(prompt).not.toMatch(/\btodoread\b|`pass-final-wave`/i)
      }
    })

    test("#when the tool is off or unavailable to the role #then tracking stays in the response and the workflow continues", () => {
      for (const offered of [tools, ["read"]]) {
        const prompt = render("openai/gpt-6.2-astra", offered)
        expect(prompt).not.toMatch(/\btodo_?(?:read|write)\b|`pass-final-wave`/i)
        expect(prompt).toMatch(/checklist in (?:the|your) response/)
        expect(prompt).toContain("## Step 1")
      }
    })
  })

  describe("#given Atlas in a request without the subagent tool", () => {
    // The role body: from the role tag to the end of the completion block.
    const roleBody = (text: string) =>
      text.slice(text.search(/^<(?:identity|role)>$/m), text.lastIndexOf("</completion_response>"))

    test("#when it is rendered for each model family #then every family gets one and the same role body, not the one for dispatching children", () => {
      // given
      const alone = {
        tools: tools.filter(tool => tool !== "subagent"),
        agents: [],
        skills: ["ulw-plan"],
      }
      const bodies = new Set<string>()

      for (const model of models) {
        const original = renderOriginalPrompt("atlas", model, { ...alone, categories: [] })
        const withChildren = renderOriginalPrompt("atlas", model, { ...full, categories: [] })
        if (original === undefined || withChildren === undefined)
          throw new Error("no Atlas prompt for " + model)

        // when
        const body = roleBody(adaptHostPrompt(original, alone, "atlas"))
        bodies.add(body)

        // then
        expect({
          model,
          same: body === roleBody(adaptHostPrompt(withChildren, full, "atlas")),
        }).toEqual({ model, same: false })
      }
      expect(bodies.size).toBe(1)
    })

    test("#when no skill is registered either #then the role body is still that one", () => {
      // given
      const withSkill = {
        tools: ["read", "glob", "grep", "shell"],
        agents: [],
        skills: ["ulw-plan"],
      }
      const without = { ...withSkill, skills: [] }
      const render = (inventory: typeof withSkill) => {
        const original = renderOriginalPrompt("atlas", "anthropic/claude-opus-5-5", {
          ...inventory,
          categories: [],
        })
        if (original === undefined) throw new Error("no Atlas prompt")
        return roleBody(adaptHostPrompt(original, inventory, "atlas"))
      }

      // then
      expect(render(without)).toBe(render(withSkill))
    })
  })

  describe("#given Atlas with the subagent tool but no child that can change files", () => {
    const roleBody = (text: string) =>
      text.slice(text.search(/^<(?:identity|role)>$/m), text.lastIndexOf("</completion_response>"))
    const render = (
      model: string,
      inventory: { tools: string[]; agents: string[]; skills: string[]; executors?: string[] },
    ) => {
      const original = renderOriginalPrompt("atlas", model, { ...inventory, categories: [] })
      if (original === undefined) throw new Error("no Atlas prompt for " + model)
      return roleBody(adaptHostPrompt(original, inventory, "atlas"))
    }
    const consult = {
      tools,
      agents: ["oracle", "zz-reviewer"],
      skills: ["ulw-plan"],
      executors: [],
    }

    test("#when it is rendered for each model family #then every family gets one role body that names the agents it can still call", () => {
      // when
      const bodies = new Set(models.map(model => render(model, consult)))

      // then
      expect(bodies.size).toBe(1)
      const [body] = bodies
      expect(body).toContain("`oracle`")
      expect(body).toContain("`zz-reviewer`")
      expect(body).not.toContain("<registered child>")
    })

    test("#when it is compared with the other cases #then it is neither the body for dispatching children nor the one without the subagent tool", () => {
      // given
      const model = "anthropic/claude-opus-5-5"
      const withExecutor = {
        ...consult,
        agents: [...consult.agents, "sisyphus-junior"],
        executors: ["sisyphus-junior"],
      }
      const withoutTool = {
        tools: tools.filter(tool => tool !== "subagent"),
        agents: [],
        skills: ["ulw-plan"],
      }

      // then
      expect(render(model, consult)).not.toBe(render(model, withExecutor))
      expect(render(model, consult)).not.toBe(render(model, withoutTool))
      expect(render(model, withExecutor)).toBe(
        render(model, { ...withExecutor, executors: undefined }),
      )
    })
  })

  describe("#given children of which the request knows who can change files", () => {
    test("#when a prompt that delegates implementation is adapted #then the child that can is named, and none when there is none", () => {
      // given
      const render = (executors: string[]) => {
        const inventory = {
          tools,
          agents: ["oracle", "zz-builder"],
          skills: ["ulw-plan"],
          executors,
        }
        const original = renderOriginalPrompt("sisyphus", "anthropic/claude-opus-5-5", {
          ...inventory,
          categories: [],
        })
        if (original === undefined) throw new Error("no Sisyphus prompt")
        return adaptHostPrompt(original, inventory, "sisyphus")
      }

      // then
      expect(render(["zz-builder"])).toContain("`zz-builder`")
      expect(render([])).not.toContain("`zz-builder`")
    })
  })

  describe("#given Sisyphus-Junior that may be called but cannot change files, next to a child that can", () => {
    const dispatch = (text: string, agent: string) =>
      text.split("\n").filter(line => line.includes('subagent {"agent":"' + agent + '"')).length
    const mixed = {
      tools,
      agents: ["oracle", "sisyphus-junior", "zz-writer"],
      skills: ["ulw-plan"],
      executors: ["zz-writer"],
    }

    test("#when an orchestration prompt is rendered #then no example call hands work to Junior and they go to the child that can", () => {
      for (const role of ["atlas", "sisyphus"])
        for (const model of models) {
          const original = renderOriginalPrompt(role, model, { ...mixed, categories: [] })
          if (original === undefined) continue

          // when
          const adapted = adaptHostPrompt(original, mixed, role)

          // then
          expect({ role, model, junior: dispatch(adapted, "sisyphus-junior") }).toEqual({
            role,
            model,
            junior: 0,
          })
          expect({ role, model, writer: dispatch(adapted, "zz-writer") > 0 }).toEqual({
            role,
            model,
            writer: true,
          })
        }
    })

    test("#when Junior can change files #then the example calls go to Junior as before", () => {
      // given
      const usual = { ...mixed, executors: ["sisyphus-junior", "zz-writer"] }
      const original = renderOriginalPrompt("atlas", "anthropic/claude-opus-5-5", {
        ...usual,
        categories: [],
      })
      if (original === undefined) throw new Error("no Atlas prompt")

      // then
      expect(adaptHostPrompt(original, usual, "atlas")).toBe(
        adaptHostPrompt(original, { ...usual, executors: undefined }, "atlas"),
      )
    })
  })

  describe("#given children that can be called but none that can change files", () => {
    // Calls that continue a child's session: upstream uses them to send fixes back to the child that did the work.
    const continuations = (text: string) =>
      text.split("\n").filter(line => line.includes("subagent {") && line.includes('"sessionID"'))
        .length
    const render = (role: string, model: string, executors: string[]) => {
      const inventory = { tools, agents: ["oracle", "zz-writer"], skills: ["ulw-plan"], executors }
      const original = renderOriginalPrompt(role, model, { ...inventory, categories: [] })
      if (original === undefined) throw new Error("no " + role + " prompt for " + model)
      return adaptHostPrompt(original, inventory, role)
    }

    test("#when a role that works itself is rendered #then it is shown fewer calls that continue a child's session than with a child that can take work", () => {
      for (const [role, model] of [
        ["sisyphus", "anthropic/claude-opus-5-5"],
        ["sisyphus", "openai/gpt-6.2-astra"],
        ["hephaestus", "openai/gpt-5.5"],
      ]) {
        // when
        const consultOnly = continuations(render(role, model, []))
        const withWorker = continuations(render(role, model, ["zz-writer"]))

        // then
        expect({ role, model, fewer: consultOnly < withWorker }).toEqual({
          role,
          model,
          fewer: true,
        })
      }
    })
  })

  describe("#given the request inventory", () => {
    test("#when the prompt is adapted #then the offered tools, agents and skills reach the model", () => {
      // given
      const inventory = {
        tools: ["read", "subagent", "zz_custom_tool"],
        agents: ["zz-custom-agent"],
        skills: ["zz-custom-skill"],
      }

      // when
      const adapted = adaptHostPrompt("Work.", inventory)

      // then
      expect(adapted).toContain("zz_custom_tool")
      expect(adapted).toContain("zz-custom-agent")
      expect(adapted).toContain("zz-custom-skill")
    })

    test("#when OpenCode 2 tool names subagent, patch and shell are offered #then native tool-gated sections activate with OpenCode 2 tool names", () => {
      // given
      const withSubagent = {
        tools: ["read", "grep", "glob", "patch", "shell", "subagent"],
        agents: ["explore"],
        skills: [],
      }
      const withoutSubagent = {
        tools: ["read", "grep", "glob", "patch", "shell"],
        agents: [],
        skills: [],
      }

      // when
      const gpt62With = adaptHostPrompt(
        renderOriginalPrompt("sisyphus", "openai/gpt-6.2-astra", {
          ...withSubagent,
          categories: [],
        })!,
        withSubagent,
        "sisyphus",
      )
      const gpt62Without = adaptHostPrompt(
        renderOriginalPrompt("sisyphus", "openai/gpt-6.2-astra", {
          ...withoutSubagent,
          categories: [],
        })!,
        withoutSubagent,
        "sisyphus",
      )
      const gpt54 = adaptHostPrompt(
        renderOriginalPrompt("sisyphus", "openai/gpt-5.4", { ...withSubagent, categories: [] })!,
        withSubagent,
        "sisyphus",
      )
      const gpt54ReadOnly = adaptHostPrompt(
        renderOriginalPrompt("oracle", "openai/gpt-5.4", {
          tools: ["read", "grep", "glob"],
          agents: [],
          skills: [],
          categories: [],
        })!,
        { tools: ["read", "grep", "glob"], agents: [], skills: [] },
        "oracle",
      )

      // then
      expect(gpt62With).not.toBe(gpt62Without)
      expect(gpt54).toContain("`patch`")
      expect(gpt54).toContain("`shell`")
      expect(gpt54).not.toContain("`apply_patch`")
      expect(gpt54ReadOnly).not.toContain("`patch`")
    })

    test("#when OpenCode 2.4.6 offers the cancel tool #then legacy background_cancel calls translate to cancel by ID without leaving legacy names", () => {
      // given
      const source =
        'Stop work with background_cancel(taskId="job_42") or refer to background_cancel.'
      const withCancel = { tools: [...tools, "cancel"], agents, skills: [] }
      const withoutCancel = { tools, agents, skills: [] }

      // when
      const adaptedWith = adaptHostPrompt(source, withCancel, "sisyphus")
      const adaptedWithout = adaptHostPrompt(source, withoutCancel, "sisyphus")

      // then
      expect(adaptedWith).toContain('cancel {"ids":["job_42"]}')
      expect(adaptedWith).not.toMatch(legacy)
      expect(adaptedWithout).not.toContain('cancel {"ids":')
      expect(adaptedWithout).not.toMatch(legacy)
    })

    test("#when rendering child cancellation #then only a specific native ID becomes a cancel call", () => {
      const inventory = { ...full, tools: [...tools, "cancel"] }
      const source =
        'background_cancel(all=true); background_cancel(taskId="bg_explore_xxx"); background_cancel(taskId="ses_123"); background_cancel(task_id="job_45"); background_cancel(session_id="ses_67"); background_cancel(task_id="bg_obsolete")'
      const adapted = adaptHostPrompt(source, inventory, "sisyphus")
      expect(adapted.match(/\bcancel \{[^}]*\}/g)).toEqual([
        'cancel {"ids":["ses_123"]}',
        'cancel {"ids":["job_45"]}',
        'cancel {"ids":["ses_67"]}',
      ])
      for (const role of ["sisyphus", "hephaestus", "atlas"]) {
        for (const model of models) {
          const original = renderOriginalPrompt(role, model, { ...inventory, categories: [] })
          if (original === undefined) continue
          expect(adaptHostPrompt(original, inventory, role)).not.toMatch(/\bbg_|\btaskId\b/)
        }
      }
    })

    test("#given Atlas without direct edit tools but with subagent and an implementing sisyphus-junior #when rendered across model families #then it delegates implementation without read-only contradictions", () => {
      // given
      const delegated = {
        tools: ["read", "glob", "grep", "subagent", "todowrite"],
        agents: ["sisyphus-junior", "explore", "oracle"],
        executors: ["sisyphus-junior"],
        skills: ["ulw-plan"],
      }

      // when / then
      for (const model of [...models, "deepseek/deepseek-v4.1-flash"]) {
        const original = renderOriginalPrompt("atlas", model, { ...delegated, categories: [] })
        if (original === undefined) throw new Error("no Atlas prompt for " + model)
        const adapted = adaptHostPrompt(original, delegated, "atlas")
        expect({ model, readOnlyContract: adapted.includes("Role scope: read-only") }).toEqual({
          model,
          readOnlyContract: false,
        })
        expect({ model, readOnlyScope: adapted.includes("within your read-only scope") }).toEqual({
          model,
          readOnlyScope: false,
        })
        expect(adapted).toContain("Role scope: coordinator without direct file-edit tools.")
        expect(adapted).toContain("sisyphus-junior")
      }
    })
  })

  describe("#given OpenCode 2.6.7 and 5.1.193 model preset routing", () => {
    const parseModelMeta = (prompt: string) => {
      const line = prompt.split("\n").find(entry => entry.startsWith("Model: {"))
      return line ? (JSON.parse(line.slice("Model: ".length)) as Record<string, unknown>) : null
    }
    const stripModelMeta = (prompt: string) =>
      prompt.replace(/^Model: \{[^\n]+\}$/m, "Model: <normalized>")
    const gpt63Cases = [
      { model: "openai/gpt-6.3-astra", provider: "openai", id: "gpt-6.3-astra" },
      { model: "openai/GPT 6.3 Astra", provider: "openai", id: "GPT 6.3 Astra" },
      { model: "GPT 6.3 Astra", provider: "", id: "GPT 6.3 Astra" },
      { model: "openai/gpt-6.3-astra/fast", provider: "openai", id: "gpt-6.3-astra/fast" },
      {
        model: "openrouter/openai/gpt-6.3-astra",
        provider: "openrouter",
        id: "openai/gpt-6.3-astra",
      },
      { model: "openai/gpt-6.3-astra-fast", provider: "openai", id: "gpt-6.3-astra-fast" },
      {
        model: "openai/gpt-6.3-astra-healthcare",
        provider: "openai",
        id: "gpt-6.3-astra-healthcare",
      },
      { model: "openai/gpt-6-3-astra", provider: "openai", id: "gpt-6-3-astra" },
      { model: "openai/gpt-63-astra", provider: "openai", id: "gpt-63-astra" },
      { model: "openai/gpt-6.3", provider: "openai", id: "gpt-6.3" },
      {
        model: "chatgpt-subscription/gpt-6.3-astra",
        provider: "chatgpt-subscription",
        id: "gpt-6.3-astra",
      },
      { model: "gpt-6.3-astra", provider: "", id: "gpt-6.3-astra" },
    ]

    test("#when GPT-6.3 IDs render across all roles #then each uses the dedicated gpt-6.3 preset and matches the canonical gpt-6.3-astra artifact outside its Model line", () => {
      for (const { model, provider, id } of gpt63Cases) {
        const canonical63 = provider ? `${provider}/gpt-6.3-astra` : "gpt-6.3-astra"
        const target62 = provider ? `${provider}/gpt-6.2-astra` : "gpt-6.2-astra"
        const legacy60 = provider ? `${provider}/gpt-6-astra` : "gpt-6-astra"
        const luna60 = provider ? `${provider}/gpt-6-luna` : "gpt-6-luna"
        const actualMeta = `Model: ${JSON.stringify({ provider, id, preset: "gpt-6.3" })}`
        const canonicalMeta = `Model: ${JSON.stringify({ provider, id: "gpt-6.3-astra", preset: "gpt-6.3" })}`
        for (const role of roles) {
          // given
          const original63 = renderOriginalPrompt(role, model, { ...full, categories: [] })
          const originalCanonical = renderOriginalPrompt(role, canonical63, {
            ...full,
            categories: [],
          })
          const original62 = renderOriginalPrompt(role, target62, { ...full, categories: [] })

          // when
          expect(original63).toBeDefined()
          expect(originalCanonical).toBeDefined()
          expect(original62).toBeDefined()
          const adapted63 = adaptHostPrompt(original63!, full, role)
          const adaptedCanonical = adaptHostPrompt(originalCanonical!, full, role)
          const adapted62 = adaptHostPrompt(original62!, full, role)

          // then
          if (["sisyphus", "hephaestus", "atlas", "sisyphus-junior"].includes(role)) {
            expect(parseModelMeta(adapted63)).toEqual({ provider, id, preset: "gpt-6.3" })
            const original60 = renderOriginalPrompt(role, legacy60, { ...full, categories: [] })!
            const originalLuna60 = renderOriginalPrompt(role, luna60, { ...full, categories: [] })!
            expect(adapted63.replace(actualMeta, () => canonicalMeta)).toBe(adaptedCanonical)
            expect(stripModelMeta(adapted63)).not.toBe(stripModelMeta(adapted62))
            expect(stripModelMeta(adapted63)).not.toBe(
              stripModelMeta(adaptHostPrompt(original60, full, role)),
            )
            expect(stripModelMeta(adapted63)).not.toBe(
              stripModelMeta(adaptHostPrompt(originalLuna60, full, role)),
            )
          } else {
            expect(adapted63).toBe(adaptedCanonical)
          }
        }
      }
    })

    test("#when Claude 5.6, Gemini Helium / 4, and OpenCode 2.6.7 GPT-6 catalog IDs render #then each resolves its expected preset and Hephaestus eligibility", () => {
      // given
      const cases = [
        {
          model: "anthropic/claude-opus-5-6",
          provider: "anthropic",
          id: "claude-opus-5-6",
          preset: "claude-opus-5-6",
          hephaestus: false,
        },
        {
          model: "anthropic/claude-opus-5.6",
          provider: "anthropic",
          id: "claude-opus-5.6",
          preset: "claude-opus-5-6",
          hephaestus: false,
        },
        {
          model: "anthropic/claude-sonnet-5-6",
          provider: "anthropic",
          id: "claude-sonnet-5-6",
          preset: "claude-sonnet-5-5",
          hephaestus: false,
        },
        {
          model: "anthropic/claude-sonnet-5.6",
          provider: "anthropic",
          id: "claude-sonnet-5.6",
          preset: "claude-sonnet-5-5",
          hephaestus: false,
        },
        {
          model: "google/gemini-helium",
          provider: "google",
          id: "gemini-helium",
          preset: "gemini-4-argon",
          hephaestus: false,
        },
        {
          model: "google/gemini-4-hydrogen",
          provider: "google",
          id: "gemini-4-hydrogen",
          preset: "gemini-4-argon",
          hephaestus: false,
        },
        {
          model: "google/gemini-4-neon",
          provider: "google",
          id: "gemini-4-neon",
          preset: "gemini-4-argon",
          hephaestus: false,
        },
        {
          model: "google/gemini-4-carbon",
          provider: "google",
          id: "gemini-4-carbon",
          preset: "gemini-4-argon",
          hephaestus: false,
        },
        {
          model: "openai/gpt-6.3-sol",
          provider: "openai",
          id: "gpt-6.3-sol",
          preset: "gpt-6-astra",
          hephaestus: true,
        },
        {
          model: "openai/gpt-6-astra",
          provider: "openai",
          id: "gpt-6-astra",
          preset: "gpt-6-astra",
          hephaestus: true,
        },
        {
          model: "openai/gpt-6.1-terra",
          provider: "openai",
          id: "gpt-6.1-terra",
          preset: "gpt-6-astra",
          hephaestus: true,
        },
        {
          model: "openai/gpt-6-cyber",
          provider: "openai",
          id: "gpt-6-cyber",
          preset: "gpt-6-astra",
          hephaestus: true,
        },
        {
          model: "openai/gpt-6.2",
          provider: "openai",
          id: "gpt-6.2",
          preset: "gpt-6.2",
          hephaestus: true,
        },
      ]

      // when / then
      for (const { model, provider, id, preset, hephaestus } of cases) {
        const sisyphus = renderOriginalPrompt("sisyphus", model, { ...full, categories: [] })!
        expect(parseModelMeta(sisyphus)).toEqual({ provider, id, preset })
        const heph = renderOriginalPrompt("hephaestus", model, { ...full, categories: [] })
        expect(heph !== undefined).toBe(hephaestus)
      }

      // Claude Sonnet 5.6 shares the Sonnet 5.5 artifact outside its Model JSON line.
      const sonnet56 = adaptHostPrompt(
        renderOriginalPrompt("sisyphus", "anthropic/claude-sonnet-5-6", {
          ...full,
          categories: [],
        })!,
        full,
        "sisyphus",
      )
      const sonnet55 = adaptHostPrompt(
        renderOriginalPrompt("sisyphus", "anthropic/claude-sonnet-5-5", {
          ...full,
          categories: [],
        })!,
        full,
        "sisyphus",
      )
      expect(
        sonnet56.replace(
          'Model: {"provider":"anthropic","id":"claude-sonnet-5-6","preset":"claude-sonnet-5-5"}',
          'Model: {"provider":"anthropic","id":"claude-sonnet-5-5","preset":"claude-sonnet-5-5"}',
        ),
      ).toBe(sonnet55)

      // Claude Opus 5.6 renders its own preset rather than Opus 5.5 or Opus 5.
      const opus56 = renderOriginalPrompt("sisyphus", "anthropic/claude-opus-5-6", {
        ...full,
        categories: [],
      })!
      const opus55 = renderOriginalPrompt("sisyphus", "anthropic/claude-opus-5-5", {
        ...full,
        categories: [],
      })!
      const opus50 = renderOriginalPrompt("sisyphus", "anthropic/claude-opus-5", {
        ...full,
        categories: [],
      })!
      expect(stripModelMeta(opus56)).not.toBe(stripModelMeta(opus55))
      expect(stripModelMeta(opus56)).not.toBe(stripModelMeta(opus50))
    })

    test("#when execute is offered without eval across Code Mode presets #then OpenCode 2 globals tools and Promise.allSettled replace Senpi eval globals", () => {
      // given
      const codeModeModels = [
        "google/gemini-helium",
        "google/gemini-4-argon",
        "google/gemini-4-hydrogen",
        "google/gemini-4-neon",
        "google/gemini-4-carbon",
        "anthropic/claude-opus-5-6",
        "anthropic/claude-sonnet-5-6",
        "anthropic/claude-fable-5.2",
        "kimi-coding/k3.1-pro",
        "zai-coding-plan/glm-5.3",
        "openai/gpt-6-luna",
        "openai/gpt-5.6",
        "openai/gpt-5.4",
      ]

      // when / then
      for (const model of codeModeModels) {
        const adapted = adaptHostPrompt(
          renderOriginalPrompt("sisyphus", model, { ...full, categories: [] })!,
          full,
          "sisyphus",
        )
        expect({ model, leftover: legacy.exec(adapted)?.[0] }).toEqual({
          model,
          leftover: undefined,
        })
        expect(adapted).toContain("`execute`")
        expect(adapted).toContain("Promise.allSettled")
        expect(adapted).toContain("tools.")
      }
    })

    test("#when todowrite is offered vs omitted on GPT-6.3 #then only the native todowrite tool name is exposed when offered", () => {
      // given
      const withTodo = { ...full, tools: [...tools, "todowrite"] }
      const withoutTodo = { ...full, tools }

      // when
      const adaptedWith = adaptHostPrompt(
        renderOriginalPrompt("sisyphus", "openai/gpt-6.3-astra", { ...withTodo, categories: [] })!,
        withTodo,
        "sisyphus",
      )
      const adaptedWithout = adaptHostPrompt(
        renderOriginalPrompt("sisyphus", "openai/gpt-6.3-astra", {
          ...withoutTodo,
          categories: [],
        })!,
        withoutTodo,
        "sisyphus",
      )

      // then
      expect(adaptedWith).toContain("todowrite")
      expect(adaptedWith).not.toContain("in the todo tool")
      expect(adaptedWithout).not.toMatch(/\btodowrite\b/i)
    })
  })

  describe("#given every upstream role prompt on every model family", () => {
    for (const model of models) {
      test(`#when ${model} renders each role #then no OmO 5.x tool name is left for the model to call`, () => {
        for (const role of roles) {
          // given
          const original = renderOriginalPrompt(role, model, { ...full, categories: [] })
          if (original === undefined) continue

          // when
          const adapted = adaptHostPrompt(original, full, role)

          // then
          expect({ role, leftover: legacy.exec(adapted)?.[0] }).toEqual({
            role,
            leftover: undefined,
          })
        }
      })
    }
  })
})
