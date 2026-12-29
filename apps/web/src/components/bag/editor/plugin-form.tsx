import {
  AGENT_NAMES,
  canonicalJson,
  type PluginInput,
  pluginPath,
  sourceAddress,
} from "@agentbag/contract"
import { Checkbox } from "@workspace/ui/components/checkbox"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@workspace/ui/components/field"
import { NativeSelectOption } from "@workspace/ui/components/native-select"
import { TriangleAlertIcon } from "lucide-react"
import { useId } from "react"
import { formProps, showProblem, useAppForm } from "@/components/form"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { TextAnchor } from "@/components/text-link"
import {
  agentsOfKind,
  EMPTY_PLUGIN,
  PLUGIN_KINDS,
  type PluginKind,
  pluginFormOf,
  readPluginForm,
  sourceOf,
} from "@/lib/plugin-form"
import { FormEnd, Unsaved } from "./form-parts"
import { type EditorProps, secretProblem, useSave } from "./save"

const asCode = {
  className: "font-mono",
  autoComplete: "off",
  autoCapitalize: "off",
  spellCheck: false,
}

/** A new plugin, or with `opened` one that is there. */
export function PluginForm({
  opened,
  ...props
}: EditorProps & {
  opened?: { path: string; base: string; plugin: PluginInput }
}) {
  const save = useSave(props)
  const form = useAppForm({
    defaultValues: opened ? pluginFormOf(opened.plugin) : EMPTY_PLUGIN,
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const read = readPluginForm(value, opened?.plugin)
      if ("problem" in read) return showProblem(formApi, read.problem)
      const text = canonicalJson(read.value)
      const path = opened?.path ?? pluginPath(read.value)
      const message =
        secretProblem(text) ?? (await save(path, text, opened?.base ?? null))
      if (message) showProblem(formApi, { message })
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        {!opened && (
          <form.AppField name="kind">
            {(field) => (
              <field.SelectField label="Kind">
                {Object.entries(PLUGIN_KINDS).map(([kind, label]) => (
                  <NativeSelectOption key={kind} value={kind}>
                    {label}
                  </NativeSelectOption>
                ))}
              </field.SelectField>
            )}
          </form.AppField>
        )}
        <form.Subscribe selector={(state) => state.values.kind}>
          {(kind) => (
            <>
              {/* What a plugin is called and which package it is stay: another
                  one is another plugin. */}
              {kind === "marketplace" && !opened && (
                <>
                  <form.AppField name="name">
                    {(field) => (
                      <field.TextField
                        label="Name"
                        hint="As its marketplace lists it, such as formatter."
                        {...asCode}
                      />
                    )}
                  </form.AppField>
                  <form.AppField name="marketplace">
                    {(field) => (
                      <field.TextField
                        label="Marketplace"
                        hint="The name the marketplace gives itself: the part after the @ in an install command."
                        {...asCode}
                      />
                    )}
                  </form.AppField>
                </>
              )}
              {kind === "npm" && !opened && (
                <form.AppField name="package">
                  {(field) => <field.TextField label="Package" {...asCode} />}
                </form.AppField>
              )}
              {kind === "npm" ? (
                <form.AppField name="version">
                  {(field) => (
                    <field.TextField
                      label="Version"
                      hint="One exact version, such as 1.2.3."
                      {...asCode}
                    />
                  )}
                </form.AppField>
              ) : (
                <>
                  {(kind === "marketplace" || !opened) && (
                    <form.AppField name="place">
                      {(field) => (
                        <field.TextField
                          label={
                            kind === "marketplace"
                              ? "Where the marketplace is"
                              : "Repository"
                          }
                          hint={
                            kind === "marketplace"
                              ? "Public only: owner/repository on GitHub, or a git address with https://."
                              : "Public only: owner/repository on GitHub."
                          }
                          {...asCode}
                        />
                      )}
                    </form.AppField>
                  )}
                  <form.AppField name="ref">
                    {(field) => (
                      <field.TextField
                        label="Tag or branch"
                        hint="Empty means the newest one."
                        {...asCode}
                      />
                    )}
                  </form.AppField>
                </>
              )}
              {kind === "marketplace" && (
                <form.Field name="agents">
                  {(field) => (
                    <Agents
                      kind={kind}
                      chosen={field.state.value}
                      errors={field.state.meta.errors}
                      onChange={(agents) => field.handleChange(agents)}
                    />
                  )}
                </form.Field>
              )}
            </>
          )}
        </form.Subscribe>
        <form.Subscribe selector={(state) => sourceOf(state.values)}>
          {(read) => (
            <Warning
              address={"value" in read ? sourceAddress(read.value) : null}
            />
          )}
        </form.Subscribe>
        <form.Subscribe selector={(state) => state.isDirty}>
          {(isDirty) => <Unsaved isDirty={isDirty} onDirty={props.onDirty} />}
        </form.Subscribe>
        <form.FormProblem />
        <FormEnd onCancel={props.onDone}>
          <form.SubmitButton>
            {opened ? "Save" : "Add plugin"}
          </form.SubmitButton>
        </FormEnd>
      </form.AppForm>
    </form>
  )
}

/** What a plugin is, next to the place to look at before it goes in. */
function Warning({ address }: { address: string | null }) {
  return (
    <Alert variant="warning" role="note">
      <TriangleAlertIcon />
      <AlertTitle>A plugin is somebody else's program</AlertTitle>
      <AlertDescription>
        <p>
          It can run commands on every machine that takes it. We do not check
          it.{" "}
          {address ? (
            <>
              Look at its source first:{" "}
              <TextAnchor
                href={address}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all"
              >
                {address.replace("https://", "")}
              </TextAnchor>
            </>
          ) : (
            "Its source is shown here once you have filled it in."
          )}
        </p>
      </AlertDescription>
    </Alert>
  )
}

function Agents({
  kind,
  chosen,
  errors,
  onChange,
}: {
  kind: PluginKind
  chosen: string[]
  errors: ({ message?: string } | undefined)[]
  onChange: (agents: string[]) => void
}) {
  const id = useId()
  return (
    <FieldSet>
      <FieldLegend variant="label">Agents</FieldLegend>
      <FieldDescription>
        Claude Code, Copilot and Droid are asked for you. Codex takes a command
        that you run, and Cursor a click in its app.
      </FieldDescription>
      <div className="grid gap-x-4 gap-y-2 max-md:gap-y-0 sm:grid-cols-2">
        {agentsOfKind(kind).map((agent) => (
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
              {AGENT_NAMES[agent]}
            </FieldLabel>
          </Field>
        ))}
      </div>
      <FieldError errors={errors} />
    </FieldSet>
  )
}
