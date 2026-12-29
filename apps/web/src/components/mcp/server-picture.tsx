import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@workspace/ui/components/avatar"
import { cn } from "@workspace/ui/lib/utils"

const COLOURS = [
  "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
  "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200",
  "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200",
  "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-200",
  "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200",
  "bg-stone-200 text-stone-800 dark:bg-stone-800 dark:text-stone-200",
]

/** The same name always gets the same colour. */
function colourOf(name: string) {
  let sum = 0
  for (const character of name) {
    sum = (sum * 31 + (character.codePointAt(0) ?? 0)) % 65_521
  }
  return COLOURS[sum % COLOURS.length]
}

/**
 * The picture of a server, handed out by this server. Without one, or until it is
 * there, the first letter of its title. The title stands beside it, so a screen
 * reader passes it over.
 */
export function ServerPicture({
  server: { name, title, picture },
}: {
  server: { name: string; title: string; picture: string | null }
}) {
  return (
    // A logo fills its square, so the corners are not cut to a circle.
    <Avatar aria-hidden className="rounded-md after:rounded-md">
      {picture && (
        <AvatarImage
          src={picture}
          alt=""
          // Many logos are dark on nothing, and would be lost on a dark page.
          className="rounded-md bg-white object-contain dark:bg-white"
        />
      )}
      <AvatarFallback
        className={cn("rounded-md font-semibold uppercase", colourOf(name))}
      >
        {/[\p{L}\p{N}]/u.exec(title)?.[0] ?? "?"}
      </AvatarFallback>
    </Avatar>
  )
}
