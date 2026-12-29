import {
  AGENT_NAMES,
  type Agent,
  canonicalJson,
  HOOK_EVENTS,
  type HookDefInput,
  type HookEvent,
} from "@agentbag/contract"
import { Checkbox } from "@workspace/ui/components/checkbox"
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@workspace/ui/components/field"
import { NativeSelectOption } from "@workspace/ui/components/native-select"
import { useId } from "react"
import { formProps, showProblem, useAppForm } from "@/components/form"
import { HOOK_AGENTS, HOOK_MOMENTS } from "@/lib/bag-items"
import { FormEnd, Unsaved } from "./form-parts"
import { type EditorProps, nameProblem, secretProblem, useSave } from "./save"

const isAboutTools = (event: string) => event.endsWith("-tool-use")

/** Another moment has a matcher only when the hook came with one. */
const hasMatcher = (event: string, hook: HookDefInput | undefined) =>
  isAboutTools(event) || (hook?.event === event && Boolean(hook.matcher))

/** A new hook, or with `opened` one that is there. */
export function HookForm({
  opened,
  ...props
}: EditorProps & {
  opened?: { path: string; base: string; hook: HookDefInput }
}) {
  const save = useSave(props)
  const hook = opened?.hook
  const form = useAppForm({
    defaultValues: {
      name: hook?.name ?? "",
      event: (hook?.event ?? "post-tool-use") as string,
      matcher: hook?.matcher ?? "",
      command: hook?.command ?? "",
      timeout: hook?.timeoutSec?.toString() ?? "",
      agents: hook?.agents ?? ([] as string[]),
    },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const { name, event, agents } = value
      const wrongName = opened ? null : nameProblem(name)
      if (wrongName) {
        return showProblem(formApi, { field: "name", message: wrongName })
      }
      const command = value.command.trim()
      const wrongCommand = command
        ? secretProblem(command)
        : "Enter the command."
      if (wrongCommand) {
        return showProblem(formApi, { field: "command", message: wrongCommand })
      }
      const timeoutSec = Number(value.timeout)
      if (value.timeout.trim() && !(timeoutSec > 0 && timeoutSec <= 86_400)) {
        const message = "Enter a number of seconds, or leave it empty."
        return showProblem(formApi, { field: "timeout", message })
      }
      const matcher = value.matcher.trim()
      const made: HookDefInput = {
        name,
        event: event as HookEvent,
        command,
        ...(matcher && hasMatcher(event, hook) && { matcher }),
        ...(timeoutSec > 0 && { timeoutSec }),
        ...(agents.length > 0 && { agents }),
      }
      const path = opened?.path ?? `hooks/${name}.json`
      const text = canonicalJson(made)
      const message = await save(path, text, opened?.base ?? null)
      if (message) showProblem(formApi, { message })
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        {!opened && (
          <form.AppField name="name">
            {(field) => (
              <field.TextField
                label="Name"
                hint="Small letters, digits and hyphens, such as format-code."
                autoComplete="off"
                autoFocus
              />
            )}
          </form.AppField>
        )}
        <form.AppField name="event">
          {(field) => (
            <field.SelectField label="When">
              {HOOK_EVENTS.map((event) => (
                <NativeSelectOption key={event} value={event}>
                  {HOOK_MOMENTS[event]}
                </NativeSelectOption>
              ))}
            </field.SelectField>
          )}
        </form.AppField>
        <form.Subscribe selector={(state) => state.values.event}>
          {(event) =>
            hasMatcher(event, hook) && (
              <form.AppField name="matcher">
                {(field) => (
                  <field.TextField
                    label={
                      isAboutTools(event) ? "Only for these tools" : "Only for"
                    }
                    hint={
                      isAboutTools(event)
                        ? "The agent's name for them, such as Edit|Write. Empty means every tool."
                        : "The agent's word for it, such as startup. Empty means always."
                    }
                    className="font-mono"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                  />
                )}
              </form.AppField>
            )
          }
        </form.Subscribe>
        <form.AppField name="command">
          {(field) => (
            <field.TextAreaField
              label="Command"
              hint="Runs on each machine with your rights. ${BAG_HOOKS} is the folder of the bag's scripts."
              placeholder="npx prettier --write ."
            />
          )}
        </form.AppField>
        <form.AppField name="timeout">
          {(field) => (
            <field.TextField
              label="Time limit in seconds"
              hint="Empty means the agent's own limit."
              inputMode="numeric"
              autoComplete="off"
            />
          )}
        </form.AppField>
        <form.Field name="agents">
          {(field) => (
            <Agents
              chosen={field.state.value}
              onChange={(agents) => field.handleChange(agents)}
            />
          )}
        </form.Field>
        <form.Subscribe selector={(state) => state.isDirty}>
          {(isDirty) => <Unsaved isDirty={isDirty} onDirty={props.onDirty} />}
        </form.Subscribe>
        <form.FormProblem />
        <FormEnd onCancel={props.onDone}>
          <form.SubmitButton>{opened ? "Save" : "Add hook"}</form.SubmitButton>
        </FormEnd>
      </form.AppForm>
    </form>
  )
}

function Agents({
  chosen,
  onChange,
}: {
  chosen: string[]
  onChange: (agents: string[]) => void
}) {
  const id = useId()
  // One that this list does not know stays, and can be taken out.
  const agents = [...new Set<string>([...HOOK_AGENTS, ...chosen])]
  return (
    <FieldSet>
      <FieldLegend variant="label">Agents</FieldLegend>
      <FieldDescription>
        Tick none to run it in all of them. Agents that are not listed have no
        hooks.
      </FieldDescription>
      <div className="grid gap-x-4 gap-y-2 max-md:gap-y-0 sm:grid-cols-2">
        {agents.map((agent) => (
          <Field key={agent} orientation="horizontal">
            <Checkbox
              id={`${id}-${agent}`}
              checked={chosen.includes(agent)}
              onCheckedChange={(isOn) =>
                onChange(
                  isOn
                    ? [...chosen, agent]
                    : chosen.filter((each) => each !== agent)
                )
              }
            />
            <FieldLabel
              htmlFor={`${id}-${agent}`}
              className="font-normal max-md:py-3"
            >
              {AGENT_NAMES[agent as Agent] ?? agent}
            </FieldLabel>
          </Field>
        ))}
      </div>
    </FieldSet>
  )
}
