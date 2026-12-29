import { useQueryClient } from "@tanstack/react-query"
import { Link, useRouter, useSearch } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@workspace/ui/components/sidebar"
import {
  BookOpenIcon,
  GlobeIcon,
  LaptopIcon,
  PackageIcon,
  PlugIcon,
  ShieldIcon,
  ShoppingBagIcon,
} from "lucide-react"
import { type ReactNode, useEffect } from "react"
import { BILLING_ENTRIES } from "@/components/billing/door"
import { HomeLink } from "@/components/home-link"
import { useServer } from "@/lib/server-info"
import { AccountMenu } from "./account-menu"
import { useScrollbarWidth } from "./scrollbar-width"

const ENTRIES = [
  { label: "Bag", icon: ShoppingBagIcon, to: "/bag" },
  { label: "Packs", icon: PackageIcon, to: "/bag/packs" },
  { label: "Skills", icon: BookOpenIcon, to: "/bag/skills" },
  { label: "MCP servers", icon: PlugIcon, to: "/bag/mcp" },
  { label: "Machines", icon: LaptopIcon, to: "/machines" },
  { label: "Security", icon: ShieldIcon, to: "/security" },
  ...BILLING_ENTRIES,
  { label: "Public page", icon: GlobeIcon, to: "/public-page" },
] as const

/** A self-hosted server has no plans, so nothing to bill. */
function useEntries() {
  const { selfHosted } = useServer()
  const billing: readonly unknown[] = BILLING_ENTRIES
  return selfHosted
    ? ENTRIES.filter((each) => !billing.includes(each))
    : ENTRIES
}

/**
 * Opens the navigation on a phone. Two plain lines, so the mark is clear at a
 * glance.
 */
function MenuButton() {
  const { toggleSidebar } = useSidebar()
  return (
    <Button variant="ghost" size="icon" onClick={toggleSidebar}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        aria-hidden="true"
        className="size-6"
      >
        <path d="M3.5 8.5h17M3.5 15.5h17" />
      </svg>
      <span className="sr-only">Open menu</span>
    </Button>
  )
}

/**
 * Fetches the code of the other screens, so no click waits for it. It starts
 * when the open screen has its data, which would otherwise come later.
 */
function useScreensAtHand() {
  const router = useRouter()
  const queryClient = useQueryClient()
  useEffect(() => {
    const stop = queryClient.getQueryCache().subscribe(({ type }) => {
      if (type !== "updated" || queryClient.isFetching() > 0) return
      stop()
      for (const { to } of ENTRIES) {
        // One that does not arrive now is fetched on the click.
        void router.loadRouteChunk(router.routesByPath[to])?.catch(() => {})
      }
    })
    return stop
  }, [router, queryClient])
}

/** The signed-in app: navigation at the side, behind a button on phones. */
export function AppShell({
  email,
  hasMcpCatalog,
  children,
}: {
  email: string
  hasMcpCatalog: boolean
  children: ReactNode
}) {
  useScreensAtHand()
  useScrollbarWidth()
  return (
    // So few entries need no folding away on a desktop, so the sidebar stays open.
    <SidebarProvider open onOpenChange={() => {}}>
      <Sidebar>
        <SidebarHeader className="px-4 py-3 max-md:hidden">
          <HomeLink className="h-7 w-auto" />
        </SidebarHeader>
        <SidebarContent>
          <Navigation hasMcpCatalog={hasMcpCatalog} />
        </SidebarContent>
        <SidebarFooter>
          <AccountMenu email={email} />
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="min-w-0">
        <header className="flex items-center gap-2 border-b px-2 py-1 md:hidden">
          <MenuButton />
          <HomeLink className="h-6 w-auto" />
        </header>
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-6 md:px-8 md:py-8">
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

function Navigation({ hasMcpCatalog }: { hasMcpCatalog: boolean }) {
  const { setOpenMobile } = useSidebar()
  const { bag } = useSearch({ strict: false })
  const entries = useEntries().filter(
    ({ to }) => to !== "/bag/mcp" || hasMcpCatalog
  )
  return (
    <SidebarGroup>
      <SidebarGroupContent>
        <nav aria-label="Main">
          <SidebarMenu className="gap-0.5">
            {entries.map((entry) => (
              <SidebarMenuItem key={entry.label}>
                <SidebarMenuButton
                  render={
                    <Link
                      to={entry.to}
                      // The packs of a bag have their address under the bag's.
                      activeOptions={{ exact: true, includeSearch: false }}
                      activeProps={{ "data-active": true }}
                      // These screens are about one bag, and stay with it.
                      search={entry.to.startsWith("/bag") ? { bag } : {}}
                      onClick={() => setOpenMobile(false)}
                    />
                  }
                >
                  <entry.icon />
                  <span>{entry.label}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </nav>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}

/** A page's title, with one clause about what it is for. */
export function PageHeader({
  title,
  description,
}: {
  title: string
  description: string
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <h1 className="font-semibold text-xl tracking-tight">{title}</h1>
      <p className="text-muted-foreground text-sm">{description}</p>
    </div>
  )
}
