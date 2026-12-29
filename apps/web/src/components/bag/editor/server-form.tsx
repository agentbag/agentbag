// biome-ignore-all lint/suspicious/noTemplateCurlyInString: placeholders of the bag
import { canonicalJson, type McpServer } from "@agentbag/contract"
import { getRouteApi } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@workspace/ui/components/field"
import {
  RadioGroup,
  RadioGroupItem,
} from "@workspace/ui/components/radio-group"
import { KeyRoundIcon } from "lucide-react"
import { useId, useState } from "react"
import { formProps, showProblem, useAppForm } from "@/components/form"
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/reui/alert"
import { TextLink } from "@/components/text-link"
import {
  EMPTY_SERVER,
  readServerForm,
  serverFormOf,
  type ServerForm as Values,
  withoutCredentials,
} from "@/lib/server-form"
import { listNames } from "../text"
import { FormEnd, Unsaved } from "./form-parts"
import { type EditorProps, nameProblem, secretProblem, useSave } from "./save"

const TRANSPORTS = {
  stdio: "Runs a command",
  http: "Reached at an address",
  sse: "Reached at an address, the older way (SSE)",
}

/** A new MCP server, or with `opened` one that is there. */
export function ServerForm({
  opened,
  ...props
}: EditorProps & {
  opened?: { path: string; base: string; server: McpServer; form: Values }
}) {
  const { hasMcpCatalog } = getRouteApi("/_app").useLoaderData().session
  const save = useSave(props)
  const [safe, setSafe] = useState<{ form: Values; names: string[] } | null>(
    null
  )
  const form = useAppForm({
    defaultValues: opened?.form ?? EMPTY_SERVER,
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      setSafe(null)
      const wrongName = opened ? null : nameProblem(value.name)
      if (wrongName) {
        return showProblem(formApi, { field: "name", message: wrongName })
      }
      const read = readServerForm(value, opened?.server)
      if ("problem" in read) return showProblem(formApi, read.problem)
      // Found here, so that a secret does not even leave the browser.
      const found = withoutCredentials(read.server)
      const replaced = found && serverFormOf(found.server)
      if (replaced) return setSafe({ form: replaced, names: found.added })
      const text = canonicalJson(read.server)
      const secret = secretProblem(text)
      const path = opened?.path ?? `mcp/${value.name}.json`
      const message = secret ?? (await save(path, text, opened?.base ?? null))
      if (message) showProblem(formApi, { message })
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        {!opened && hasMcpCatalog && (
          <p className="text-muted-foreground text-sm">
            Many servers can be added with one click from{" "}
            <TextLink to="/bag/mcp" search={{ bag: props.screen.bag.slug }}>
              MCP servers
            </TextLink>
            .
          </p>
        )}
        {!opened && (
          <form.AppField name="name">
            {(field) => (
              <field.TextField
                label="Name"
                hint="Small letters, digits and hyphens, such as github."
                autoComplete="off"
                autoFocus
              />
            )}
          </form.AppField>
        )}
        <form.Field name="transport">
          {(field) => (
            <Transport
              value={field.state.value}
              onChange={(value) => field.handleChange(value)}
            />
          )}
        </form.Field>
        <form.Subscribe selector={(state) => state.values.transport}>
          {(transport) =>
            transport === "stdio" ? (
              <>
                <form.AppField name="command">
                  {(field) => (
                    <field.TextField
                      label="Command"
                      placeholder="npx"
                      className="font-mono"
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                    />
                  )}
                </form.AppField>
                <form.AppField name="args">
                  {(field) => (
                    <field.TextAreaField
                      label="Arguments"
                      hint="One on each line."
                      placeholder={"-y\n@example/server@1.2.3"}
                    />
                  )}
                </form.AppField>
                <form.AppField name="env">
                  {(field) => (
                    <field.TextAreaField
                      label="Environment"
                      hint="NAME=value, one on each line. For a secret write ${NAME} as the value, and set the variable NAME on each machine."
                      placeholder={"API_KEY=${EXAMPLE_API_KEY}\nLOG_LEVEL=info"}
                    />
                  )}
                </form.AppField>
              </>
            ) : (
              <>
                <form.AppField name="url">
                  {(field) => (
                    <field.TextField
                      label="Address"
                      placeholder="https://example.com/mcp"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  )}
                </form.AppField>
                <form.AppField name="headers">
                  {(field) => (
                    <field.TextAreaField
                      label="Headers"
                      hint="Name: value, one on each line. For a secret write ${NAME} in its place, and set the variable NAME on each machine."
                      placeholder="Authorization: Bearer ${EXAMPLE_TOKEN}"
                    />
                  )}
                </form.AppField>
              </>
            )
          }
        </form.Subscribe>
        {safe && (
          <Alert variant="warning">
            <KeyRoundIcon />
            <AlertTitle>This holds a secret</AlertTitle>
            <AlertDescription>
              Secrets stay on your machines. The bag holds a placeholder in its
              place, and you set {listNames(safe.names)} on each machine.
            </AlertDescription>
            <AlertAction>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  for (const [key, value] of Object.entries(safe.form)) {
                    form.setFieldValue(key as keyof Values, value)
                  }
                  setSafe(null)
                }}
              >
                Use placeholders
              </Button>
            </AlertAction>
          </Alert>
        )}
        <form.Subscribe selector={(state) => state.isDirty}>
          {(isDirty) => <Unsaved isDirty={isDirty} onDirty={props.onDirty} />}
        </form.Subscribe>
        <form.FormProblem />
        <FormEnd onCancel={props.onDone}>
          <form.SubmitButton>
            {opened ? "Save" : "Add server"}
          </form.SubmitButton>
        </FormEnd>
      </form.AppForm>
    </form>
  )
}

function Transport({
  value,
  onChange,
}: {
  value: Values["transport"]
  onChange: (value: Values["transport"]) => void
}) {
  const id = useId()
  return (
    <FieldSet>
      <FieldLegend variant="label">How it runs</FieldLegend>
      <RadioGroup
        value={value}
        onValueChange={(next) => onChange(next as Values["transport"])}
      >
        {Object.entries(TRANSPORTS).map(([transport, label]) => (
          <Field key={transport} orientation="horizontal">
            <RadioGroupItem value={transport} id={`${id}-${transport}`} />
            <FieldLabel
              htmlFor={`${id}-${transport}`}
              className="font-normal max-md:py-3"
            >
              {label}
            </FieldLabel>
          </Field>
        ))}
      </RadioGroup>
    </FieldSet>
  )
}
