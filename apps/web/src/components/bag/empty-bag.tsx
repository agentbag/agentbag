import { NoMachine } from "@/components/setup-command"

/** `slug` names a bag that setup does not take by itself. */
export function EmptyBag({ slug }: { slug: string | undefined }) {
  return (
    <NoMachine
      title="No machine has synced yet"
      description="Run this command on the machine whose setup you want to keep."
      slug={slug}
    />
  )
}
