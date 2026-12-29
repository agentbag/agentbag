import { useQueryClient } from "@tanstack/react-query"
import { getRouteApi } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import {
  ChevronsUpDownIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { ButtonLink } from "@/components/button-link"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { NameForm } from "@/components/name-form"
import { TextLink } from "@/components/text-link"
import { WhileOpen } from "@/components/while-open"
import { BAG_KEY } from "@/lib/bag-queries"
import { BILLING_PATH } from "@/lib/billing-path"
import { BagName } from "@/lib/names"
import { NO_ANSWER, useAction } from "@/lib/use-action"
import { createBag, deleteBag, renameBag } from "@/server/functions/bags"
import type { BagScreen } from "@/server/services/bagView"
import { plural } from "./text"

const GONE = "This bag is not there any more. Reload the page."

/** The bags of the account in a menu, to look at another one. */
export function BagChoices({
  bags,
  current,
  onChoose,
}: {
  bags: BagScreen["bags"]
  current: string
  onChoose: (slug: string) => void
}) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>Your bags</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={current} onValueChange={onChoose}>
        {bags.map((bag) => (
          <DropdownMenuRadioItem
            key={bag.id}
            value={bag.slug}
            className="break-words"
          >
            <span className="min-w-0">{bag.name}</span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  )
}

/** Switches the bag of the Bag screen, makes one, renames and deletes it. */
export function BagMenu({ screen }: { screen: BagScreen }) {
  const { bag, bags } = screen
  const navigate = getRouteApi("/_app/bag").useNavigate()
  const [open, setOpen] = useState<"new" | "rename" | "delete" | null>(null)
  const close = () => setOpen(null)
  const show = (slug?: string) =>
    navigate({ search: slug ? { bag: slug } : {} })
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="max-md:min-h-11 max-md:min-w-11"
              aria-label="Switch or manage bags"
            />
          }
        >
          <ChevronsUpDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="min-w-48 max-w-[min(20rem,calc(100vw-2rem))]"
        >
          <BagChoices bags={bags} current={bag.slug} onChoose={show} />
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setOpen("new")}>
            <PlusIcon />
            New bag
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setOpen("rename")}>
            <PencilIcon />
            Rename this bag
          </DropdownMenuItem>
          {bags.length > 1 && (
            <DropdownMenuItem
              variant="destructive"
              onClick={() => setOpen("delete")}
            >
              <Trash2Icon />
              Delete this bag
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={open === "new" || open === "rename"}
        onOpenChange={(next) => !next && close()}
      >
        <DialogContent>
          <WhileOpen open={open === "new" || open === "rename"}>
            {open === "rename" ? (
              <RenameBag bag={bag} onDone={close} />
            ) : (
              <NewBag
                screen={screen}
                onDone={(slug) => {
                  close()
                  void show(slug)
                }}
              />
            )}
          </WhileOpen>
        </DialogContent>
      </Dialog>
      <DeleteBag
        bag={bag}
        open={open === "delete"}
        onClose={close}
        onDeleted={() => void show()}
      />
    </>
  )
}

function useRefreshBags() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: BAG_KEY })
}

function NewBag({
  screen: { bags, canCreate },
  onDone,
}: {
  screen: BagScreen
  onDone: (slug: string) => void
}) {
  const act = useAction()
  const refresh = useRefreshBags()
  const [full, setFull] = useState(!canCreate)
  if (full) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Your plan has no room for another bag</DialogTitle>
          <DialogDescription>
            Your plan holds {plural(bags.length, "bag")}. With Pro you have as
            many as you like, for example one for work and one for yourself.
          </DialogDescription>
        </DialogHeader>
        <ButtonLink to={BILLING_PATH}>See Pro</ButtonLink>
      </>
    )
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>New bag</DialogTitle>
        <DialogDescription>
          A second setup, apart from this one. It starts empty.
        </DialogDescription>
      </DialogHeader>
      <NameForm
        schema={BagName}
        submitLabel="Create"
        onSubmit={async (name) => {
          const done = await act(createBag({ data: { name } }))
          if (!done) return NO_ANSWER
          if (done.answer.status === "no_room") {
            setFull(true)
            return null
          }
          await refresh()
          onDone(done.answer.slug)
          toast.success("Bag created")
          return null
        }}
      />
    </>
  )
}

type Bag = BagScreen["bag"]

function RenameBag({ bag, onDone }: { bag: Bag; onDone: () => void }) {
  const act = useAction()
  const refresh = useRefreshBags()
  return (
    <>
      <DialogHeader>
        <DialogTitle>Rename bag</DialogTitle>
      </DialogHeader>
      <NameForm
        name={bag.name}
        schema={BagName}
        submitLabel="Save"
        onSubmit={async (name) => {
          const done = await act(renameBag({ data: { id: bag.id, name } }))
          if (!done) return NO_ANSWER
          if (!done.answer) return GONE
          await refresh()
          onDone()
          return null
        }}
      />
    </>
  )
}

function DeleteBag({
  bag,
  open,
  onClose,
  onDeleted,
}: {
  bag: Bag
  open: boolean
  onClose: () => void
  onDeleted: () => void
}) {
  const act = useAction()
  const refresh = useRefreshBags()
  const remove = async () => {
    const done = await act(deleteBag({ data: { id: bag.id } }))
    if (!done) return NO_ANSWER
    const { answer } = done
    switch (answer.status) {
      case "followed":
        return <Followed machines={answer.machines} />
      case "last":
        return "This is your only bag, and an account keeps one."
      case "deleted":
        toast.success("Bag deleted")
        break
      case "gone":
        break
    }
    onDeleted()
    await refresh()
    return null
  }
  return (
    <ConfirmDialog
      open={open}
      title={`Delete ${bag.name}?`}
      description="Everything in this bag and its whole history are deleted for good. This cannot be undone."
      confirmLabel="Delete bag"
      onConfirm={remove}
      onClose={onClose}
    />
  )
}

/** Machines that follow a bag keep it from being deleted. */
function Followed({ machines }: { machines: string[] }) {
  return (
    <>
      {machines.join(", ")} {machines.length === 1 ? "follows" : "follow"} this
      bag. Remove {machines.length === 1 ? "it" : "them"} under{" "}
      <TextLink to="/machines">Machines</TextLink> first, or run setup there
      with another bag.
    </>
  )
}
