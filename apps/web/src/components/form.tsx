import {
  type AnyFormApi,
  createFormHook,
  createFormHookContexts,
} from "@tanstack/react-form"
import { Button } from "@workspace/ui/components/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@workspace/ui/components/input-group"
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from "@workspace/ui/components/input-otp"
import { NativeSelect } from "@workspace/ui/components/native-select"
import { Spinner } from "@workspace/ui/components/spinner"
import { Textarea } from "@workspace/ui/components/textarea"
import { CircleAlertIcon, EyeIcon, EyeOffIcon } from "lucide-react"
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react"
import { Alert, AlertDescription } from "@/components/reui/alert"
import type { Problem } from "@/lib/problem"

const { fieldContext, formContext, useFieldContext, useFormContext } =
  createFormHookContexts()

/** Ids and error state that tie a text field's parts together. */
function useTextField() {
  const field = useFieldContext<string>()
  const id = useId()
  const { errors, isTouched } = field.state.meta
  // What was typed before the page became interactive is in the input, not in
  // the form yet. Runs once, when the field appears.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on mount
  useEffect(() => {
    const typed = document.getElementById(id)
    if (
      typed instanceof HTMLInputElement &&
      typed.value !== field.state.value
    ) {
      field.handleChange(typed.value)
    }
  }, [])
  const shown = isTouched ? errors : []
  const invalid = shown.length > 0
  return {
    field,
    errors: shown,
    errorId: `${id}-error`,
    hintId: `${id}-hint`,
    invalid,
    input: {
      id,
      name: field.name,
      value: field.state.value,
      onBlur: field.handleBlur,
      "aria-invalid": invalid,
    },
  }
}

type TextFieldProps = Omit<ComponentProps<"input">, "value" | "onChange"> & {
  label: string
  hint?: string
}

function TextField({ label, hint, ...props }: TextFieldProps) {
  const { field, errors, errorId, hintId, invalid, input } = useTextField()
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={input.id}>{label}</FieldLabel>
      <Input
        {...input}
        aria-describedby={invalid ? errorId : hint && hintId}
        onChange={(event) => field.handleChange(event.target.value)}
        {...props}
      />
      {hint && !invalid && (
        <FieldDescription id={hintId}>{hint}</FieldDescription>
      )}
      <FieldError id={errorId} errors={errors} />
    </Field>
  )
}

type TextAreaFieldProps = Omit<
  ComponentProps<"textarea">,
  "value" | "onChange"
> & { label: string; hint?: ReactNode }

/** More than one line of text, which is code or read by a program. */
function TextAreaField({ label, hint, ...props }: TextAreaFieldProps) {
  const { field, errors, errorId, hintId, invalid, input } = useTextField()
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={input.id}>{label}</FieldLabel>
      <Textarea
        {...input}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        className="break-all font-mono"
        aria-describedby={invalid ? errorId : hint ? hintId : undefined}
        onChange={(event) => field.handleChange(event.target.value)}
        {...props}
      />
      {hint && !invalid && (
        <FieldDescription id={hintId}>{hint}</FieldDescription>
      )}
      <FieldError id={errorId} errors={errors} />
    </Field>
  )
}

/** One of a few. The options are the children. */
function SelectField({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  const { field, errors, errorId, hintId, invalid, input } = useTextField()
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={input.id}>{label}</FieldLabel>
      <NativeSelect
        {...input}
        className="w-full"
        aria-describedby={invalid ? errorId : hint && hintId}
        onChange={(event) => field.handleChange(event.target.value)}
      >
        {children}
      </NativeSelect>
      {hint && !invalid && (
        <FieldDescription id={hintId}>{hint}</FieldDescription>
      )}
      <FieldError id={errorId} errors={errors} />
    </Field>
  )
}

type PasswordFieldProps = TextFieldProps & {
  /** Sits beside the label, for example a link to reset the password. */
  aside?: ReactNode
}

function PasswordField({ label, hint, aside, ...props }: PasswordFieldProps) {
  const { field, errors, errorId, hintId, invalid, input } = useTextField()
  const [visible, setVisible] = useState(false)
  return (
    <Field data-invalid={invalid}>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={input.id}>{label}</FieldLabel>
        {aside}
      </div>
      <InputGroup>
        <InputGroupInput
          {...input}
          type={visible ? "text" : "password"}
          aria-describedby={invalid ? errorId : hint && hintId}
          onChange={(event) => field.handleChange(event.target.value)}
          {...props}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-sm"
            aria-label={visible ? "Hide password" : "Show password"}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOffIcon /> : <EyeIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {hint && !invalid && (
        <FieldDescription id={hintId}>{hint}</FieldDescription>
      )}
      <FieldError id={errorId} errors={errors} />
    </Field>
  )
}

const HALVES = [
  [0, 1, 2],
  [3, 4, 5],
]

/** Six digits from an authenticator app. The last digit sends the form. */
function CodeField({
  label,
  ...props
}: {
  label: string
  autoFocus?: boolean
}) {
  const { field, errors, errorId, invalid, input } = useTextField()
  const form = useFormContext()
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={input.id}>{label}</FieldLabel>
      <InputOTP
        {...input}
        maxLength={6}
        inputMode="numeric"
        autoComplete="one-time-code"
        aria-describedby={invalid ? errorId : undefined}
        // Copied codes often come with a space in the middle.
        pasteTransformer={(pasted) => pasted.replace(/\D/g, "")}
        onChange={(value) => field.handleChange(value)}
        onComplete={() => void form.handleSubmit()}
        {...props}
      >
        {HALVES.map((slots, half) => (
          <div key={slots[0]} className="flex items-center">
            {half > 0 && <InputOTPSeparator />}
            <InputOTPGroup>
              {slots.map((index) => (
                <InputOTPSlot
                  key={index}
                  index={index}
                  aria-invalid={invalid}
                  className="w-10"
                />
              ))}
            </InputOTPGroup>
          </div>
        ))}
      </InputOTP>
      <FieldError id={errorId} errors={errors} />
    </Field>
  )
}

/** The one line for a problem that belongs to no field. */
function FormProblem() {
  const form = useFormContext()
  return (
    <form.Subscribe selector={(state) => state.errorMap.onSubmit}>
      {(problem) =>
        typeof problem === "string" && (
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertDescription className="text-foreground">
              {problem}
            </AlertDescription>
          </Alert>
        )
      }
    </form.Subscribe>
  )
}

function SubmitButton({ children, ...props }: ComponentProps<typeof Button>) {
  const form = useFormContext()
  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(isSubmitting) => (
        <ProgressButton type="submit" busy={isSubmitting} {...props}>
          {children}
        </ProgressButton>
      )}
    </form.Subscribe>
  )
}

/**
 * A button that shows work in progress and takes no second click. The spinner
 * lies over the label, which keeps its place, so the button keeps its size.
 */
export function ProgressButton({
  busy,
  disabled,
  children,
  ...props
}: ComponentProps<typeof Button> & { busy: boolean }) {
  return (
    <Button disabled={busy || disabled} aria-busy={busy} {...props}>
      {busy ? (
        <>
          <Spinner className="absolute" />
          <span className="inline-flex items-center gap-[inherit] opacity-0">
            {children}
          </span>
        </>
      ) : (
        children
      )}
    </Button>
  )
}

const { useAppForm } = createFormHook({
  fieldComponents: {
    TextField,
    TextAreaField,
    SelectField,
    PasswordField,
    CodeField,
  },
  formComponents: { FormProblem, SubmitButton },
  fieldContext,
  formContext,
})

export { useAppForm }

/** Puts the server's answer next to its field, or above the button. */
export function showProblem(form: AnyFormApi, { field, message }: Problem) {
  form.setErrorMap({
    onSubmit: field
      ? { fields: { [field]: [{ message }] } }
      : { form: message, fields: {} },
  })
}

/** A wrong code goes away, so the next one is sent once it is complete. */
export function showCodeProblem(form: AnyFormApi, problem: Problem) {
  if (problem.field) form.setFieldValue("code", "")
  showProblem(form, problem)
}

/** The props of every form element here: the app checks the input, not the browser. */
export function formProps(form: { handleSubmit: () => Promise<void> }) {
  return {
    noValidate: true,
    className: "flex flex-col gap-5",
    onSubmit: (event: React.FormEvent) => {
      event.preventDefault()
      // A form inside a dialog must not send the page's form as well.
      event.stopPropagation()
      void form.handleSubmit()
    },
  }
}
