import { LockIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"

export function ReadOnlyBag() {
  return (
    <Alert variant="warning" role="note">
      <LockIcon />
      <AlertTitle>This bag is read-only</AlertTitle>
      <AlertDescription>
        Your plan has no room for it, so its packs cannot be changed. Nothing in
        it is lost.
      </AlertDescription>
    </Alert>
  )
}
