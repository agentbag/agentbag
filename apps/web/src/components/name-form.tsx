import { z } from "zod"
import { formProps, showProblem, useAppForm } from "@/components/form"

/** One name and its button. `onSubmit` answers what went wrong, or `null`. */
export function NameForm({
  name = "",
  schema,
  submitLabel,
  onSubmit,
}: {
  name?: string
  schema: z.ZodType<string, string>
  submitLabel: string
  onSubmit: (name: string) => Promise<string | null>
}) {
  const form = useAppForm({
    defaultValues: { name },
    validators: { onSubmit: z.object({ name: schema }) },
    canSubmitWhenInvalid: true,
    onSubmit: async ({ value, formApi }) => {
      const message = await onSubmit(value.name.trim())
      if (message) showProblem(formApi, { message })
    },
  })
  return (
    <form {...formProps(form)}>
      <form.AppForm>
        <form.AppField name="name">
          {(field) => (
            <field.TextField label="Name" autoComplete="off" autoFocus />
          )}
        </form.AppField>
        <form.FormProblem />
        <form.SubmitButton>{submitLabel}</form.SubmitButton>
      </form.AppForm>
    </form>
  )
}
