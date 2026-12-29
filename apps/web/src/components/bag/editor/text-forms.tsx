// biome-ignore-all lint/suspicious/noTemplateCurlyInString: placeholders of the bag
import {
  AGENT_NAMES,
  type Agent,
  isIgnoredPath,
  McpServer,
} from "@agentbag/contract"
import { NativeSelectOption } from "@workspace/ui/components/native-select"
import { formProps, showProblem, useAppForm } from "@/components/form"
import { INSTRUCTION_AGENTS, SHARED_INSTRUCTIONS } from "@/lib/bag-items"
import { withoutCredentials } from "@/lib/server-form"
import { newSkill, skillProblem, withSkillName } from "@/lib/skill-text"
import type { BagScreen } from "@/server/services/bagView"
import { FormEnd, Unsaved } from "./form-parts"
import {
  type EditorProps,
  nameProblem,
  type Opened,
  parseJson,
  secretProblem,
  useSave,
} from "./save"

/** A long text field, high enough to write in. */
const TALL = "min-h-72 break-words font-mono"

/** A new skill: its name and the text of its `SKILL.md`. */
export function SkillForm(props: EditorProps) {
  const save = useSave(props)
  const form = useAppForm({
    defaultValues: { name: "", text: newSkill("") },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value: { name, text }, formApi }) => {
      const wrongName = nameProblem(name)
      if (wrongName) {
        return showProblem(formApi, { field: "name", message: wrongName })
      }
      const wrongText = skillProblem(text, name) ?? secretProblem(text)
      if (wrongText) {
        return showProblem(formApi, { field: "text", message: wrongText })
      }
      const message = await save(`skills/${name}/SKILL.md`, text, null)
      if (message) showProblem(formApi, { message })
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField
          name="name"
          listeners={{
            onChange: ({ value }) =>
              form.setFieldValue("text", (text) => withSkillName(text, value)),
          }}
        >
          {(field) => (
            <field.TextField
              label="Name"
              hint="Small letters, digits and hyphens, such as code-review."
              autoComplete="off"
              autoFocus
            />
          )}
        </form.AppField>
        <form.AppField name="text">
          {(field) => (
            <field.TextAreaField
              label="SKILL.md"
              hint="The description tells an agent when to use the skill. Below the second line of dashes goes what it should do. More files can be added once the skill is there."
              className={TALL}
            />
          )}
        </form.AppField>
        <form.Subscribe selector={(state) => state.isDirty}>
          {(isDirty) => <Unsaved isDirty={isDirty} onDirty={props.onDirty} />}
        </form.Subscribe>
        <form.FormProblem />
        <FormEnd onCancel={props.onDone}>
          <form.SubmitButton>Add skill</form.SubmitButton>
        </FormEnd>
      </form.AppForm>
    </form>
  )
}

/** The text of a file that is there. */
export function TextForm({
  opened,
  ...props
}: EditorProps & { opened: Opened }) {
  const { path, base } = opened
  const isSkill = /^skills\/[^/]+\/SKILL\.md$/.test(path)
  const save = useSave(props)
  const form = useAppForm({
    defaultValues: { text: opened.text },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value: { text }, formApi }) => {
      const wrong =
        (isSkill && skillProblem(text, null)) ||
        (path.startsWith("mcp/") && credentialProblem(text)) ||
        secretProblem(text)
      if (wrong) {
        return showProblem(formApi, { field: "text", message: wrong })
      }
      const message = await save(path, text, base)
      if (message) showProblem(formApi, { message })
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="text">
          {(field) => (
            <field.TextAreaField label="Text" className={TALL} autoFocus />
          )}
        </form.AppField>
        <form.Subscribe selector={(state) => state.isDirty}>
          {(isDirty) => <Unsaved isDirty={isDirty} onDirty={props.onDirty} />}
        </form.Subscribe>
        <form.FormProblem />
        <FormEnd onCancel={props.onDone}>
          <form.SubmitButton>Save</form.SubmitButton>
        </FormEnd>
      </form.AppForm>
    </form>
  )
}

/** A credential that only its name gives away, as in `DB_PASSWORD`. */
function credentialProblem(text: string) {
  const { data } = McpServer.safeParse(parseJson(text))
  return data && withoutCredentials(data)
    ? "This holds a secret. Write ${NAME} in its place, and set the variable NAME on each machine."
    : null
}

/** One more file in the folder of a skill or of the hooks' scripts. */
export function FileForm({
  folder,
  ...props
}: EditorProps & { folder: string }) {
  const save = useSave(props)
  const form = useAppForm({
    defaultValues: { name: "", text: "" },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value: { name, text }, formApi }) => {
      const wrongName = fileNameProblem(name.trim())
      if (wrongName) {
        return showProblem(formApi, { field: "name", message: wrongName })
      }
      const wrongText = secretProblem(text)
      if (wrongText) {
        return showProblem(formApi, { field: "text", message: wrongText })
      }
      const message = await save(`${folder}/${name.trim()}`, text, null)
      if (message) showProblem(formApi, { message })
    },
  })
  const isScript = !folder.startsWith("skills/")
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="name">
          {(field) => (
            <field.TextField
              label="File name"
              hint={
                isScript
                  ? "For example format.sh. A hook runs it as ${BAG_HOOKS}/format.sh."
                  : "It may be in a folder, such as references/rules.md."
              }
              autoComplete="off"
              autoFocus
            />
          )}
        </form.AppField>
        <form.AppField name="text">
          {(field) => <field.TextAreaField label="Text" className={TALL} />}
        </form.AppField>
        <form.Subscribe selector={(state) => state.isDirty}>
          {(isDirty) => <Unsaved isDirty={isDirty} onDirty={props.onDirty} />}
        </form.Subscribe>
        <form.FormProblem />
        <FormEnd onCancel={props.onDone}>
          <form.SubmitButton>Add file</form.SubmitButton>
        </FormEnd>
      </form.AppForm>
    </form>
  )
}

function fileNameProblem(name: string) {
  if (!name) return "Enter a file name."
  return isIgnoredPath(name)
    ? "Files with this name never go into a bag: they often hold secrets."
    : null
}

/** The instructions that the bag does not have yet. */
export function missingInstructions(screen: BagScreen) {
  const items = screen.groups.find(({ kind }) => kind === "instructions")?.items
  const there = new Set(items?.map(({ id }) => id))
  return [SHARED_INSTRUCTIONS, ...INSTRUCTION_AGENTS].filter(
    (reader) => !there.has(`instructions/${reader}.md`)
  )
}

/** Instructions for every agent, or for one. */
export function InstructionsForm(props: EditorProps) {
  const readers = missingInstructions(props.screen)
  const save = useSave(props)
  const form = useAppForm({
    defaultValues: { reader: readers[0] ?? "", text: "" },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value: { reader, text }, formApi }) => {
      const wrong = text.trim() ? secretProblem(text) : "Enter the text."
      if (wrong) {
        return showProblem(formApi, { field: "text", message: wrong })
      }
      const message = await save(`instructions/${reader}.md`, text, null)
      if (message) showProblem(formApi, { message })
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="reader">
          {(field) => (
            <field.SelectField
              label="Read by"
              hint="What the bag has already is changed from its own entry."
            >
              {readers.map((reader) => (
                <NativeSelectOption key={reader} value={reader}>
                  {reader === SHARED_INSTRUCTIONS
                    ? "Every agent"
                    : `${AGENT_NAMES[reader as Agent]} only`}
                </NativeSelectOption>
              ))}
            </field.SelectField>
          )}
        </form.AppField>
        <form.AppField name="text">
          {(field) => (
            <field.TextAreaField
              label="Instructions"
              hint="What the agent reads before it starts, in Markdown."
              className={TALL}
            />
          )}
        </form.AppField>
        <form.Subscribe selector={(state) => state.isDirty}>
          {(isDirty) => <Unsaved isDirty={isDirty} onDirty={props.onDirty} />}
        </form.Subscribe>
        <form.FormProblem />
        <FormEnd onCancel={props.onDone}>
          <form.SubmitButton>Add instructions</form.SubmitButton>
        </FormEnd>
      </form.AppForm>
    </form>
  )
}
