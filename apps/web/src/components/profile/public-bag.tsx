import type { ReactNode } from "react"
import { HomeLink } from "@/components/home-link"
import { Badge } from "@/components/reui/badge"
import { pageHead } from "@/lib/page-title"
import { NO_INDEX } from "@/lib/robots"
import type { bagPage } from "@/server/functions/profile"

type PublicBagPage = NonNullable<Awaited<ReturnType<typeof bagPage>>>

/** What everybody sees of a bag that its owner made public. */
export function PublicBag({
  bag: { handle, skills, moreSkills, packs, mcpServers, moreMcpServers },
  action,
  packName = ({ name }) => name,
}: {
  bag: PublicBagPage
  /** Goes under the title. */
  action?: ReactNode
  /** Where packs have a page of their own, this links to it. */
  packName?: (pack: PublicBagPage["packs"][number]) => ReactNode
}) {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-10 px-4 py-10 md:px-8 md:py-14">
      <div className="flex flex-col items-start gap-6">
        <div className="flex max-w-[65ch] flex-col gap-3">
          <h1 className="text-balance font-semibold text-3xl tracking-tight md:text-4xl">
            What's in {handle}'s bag
          </h1>
          <p className="text-pretty text-base text-muted-foreground md:text-lg">
            The coding-agent setup {handle} chose to show: names and
            descriptions, without the files.
          </p>
        </div>
        {action}
      </div>

      <div className="grid gap-10 lg:grid-cols-[2fr_1fr] lg:gap-12">
        <Block title="Skills">
          {skills.length > 0 ? (
            // The size and the wrapping are set once here: a bag can list 60 skills.
            <ul className="flex flex-col divide-y break-words border-y text-base">
              {skills.map(({ name, description, pack }) => (
                <li key={name} className="flex flex-col gap-1 py-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 font-medium font-mono">{name}</h3>
                    {pack && <Badge variant="outline">{pack}</Badge>}
                  </div>
                  {description && (
                    <p className="max-w-[70ch] text-pretty text-muted-foreground">
                      {description}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-base text-muted-foreground">
              No skills in this bag.
            </p>
          )}
          <More count={moreSkills} />
        </Block>

        <div className="flex min-w-0 flex-col gap-10">
          {packs.length > 0 && (
            <Block title="Packs">
              <ul className="flex flex-col gap-2 text-base">
                {packs.map((pack) => (
                  <li key={pack.slug}>{packName(pack)}</li>
                ))}
              </ul>
            </Block>
          )}
          {mcpServers.length > 0 && (
            <Block title="MCP servers">
              <ul className="flex flex-col gap-1 font-mono text-base">
                {mcpServers.map(({ name }) => (
                  <li key={name} className="break-words">
                    {name}
                  </li>
                ))}
              </ul>
              <More count={moreMcpServers} />
            </Block>
          )}
        </div>
      </div>
    </main>
  )
}

/** The same page on a self-hosted server, which has no public site around it. */
export function OwnServerBag({ bag }: { bag: PublicBagPage }) {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="border-b px-4 py-3 md:px-8">
        <HomeLink className="h-7 w-auto" />
      </header>
      <PublicBag bag={bag} />
    </div>
  )
}

export function ownServerBagHead(handle: string) {
  const { meta } = pageHead(`What's in ${handle}'s bag`)()
  return { meta: [...meta, NO_INDEX] }
}

function More({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <p className="text-base text-muted-foreground">
      and {count.toLocaleString("en-US")} more
    </p>
  )
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="font-semibold text-xl tracking-tight">{title}</h2>
      {children}
    </section>
  )
}
