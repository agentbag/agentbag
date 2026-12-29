import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { LoadProblem } from "@/components/bag/parts"
import { useLiveBags } from "@/components/bag/use-live-bags"
import { Machines, MachinesSkeleton } from "@/components/machines/machines"
import { NoMachine } from "@/components/setup-command"
import { PageHeader } from "@/components/shell/app-shell"
import { machinesQuery, skillUpdatesQuery } from "@/lib/machine-queries"
import { pageHead } from "@/lib/page-title"
import { readAhead } from "@/lib/queries"

export const Route = createFileRoute("/_app/machines")({
  loader: ({ context }) => {
    readAhead(context.queryClient, machinesQuery)
    readAhead(context.queryClient, skillUpdatesQuery)
  },
  head: pageHead("Machines"),
  component: MachinesPage,
})

function MachinesPage() {
  useLiveBags()
  const { data: screen, error, refetch } = useQuery(machinesQuery)
  return (
    <>
      <PageHeader
        title="Machines"
        description="Where your setup is installed, which agents it goes into, and what is synced."
      />
      {error && !screen && (
        <LoadProblem error={error} what="Your machines" onRetry={refetch} />
      )}
      {!error && !screen && <MachinesSkeleton />}
      {screen?.machines.length === 0 && (
        <NoMachine
          title="No machines yet"
          description="Run this command on a machine, then confirm it in your browser."
        />
      )}
      {screen && screen.machines.length > 0 && <Machines screen={screen} />}
    </>
  )
}
