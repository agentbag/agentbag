import { PRODUCT_NAME } from "@agentbag/contract"
import { Link } from "@tanstack/react-router"
import { Logo } from "./logo"

export function HomeLink({ className }: { className?: string }) {
  return (
    <Link
      to="/"
      aria-label={`${PRODUCT_NAME} home`}
      className="flex min-h-11 items-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:min-h-0"
    >
      <Logo className={className} />
    </Link>
  )
}
