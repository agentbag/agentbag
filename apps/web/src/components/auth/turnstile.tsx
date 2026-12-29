import { useEffect, useEffectEvent, useRef } from "react"

const SCRIPT =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string
      size: "flexible"
      callback: (token: string) => void
      "expired-callback": () => void
      "error-callback": () => void
    }
  ) => string
  remove: (widget: string) => void
}

let loading: Promise<TurnstileApi> | undefined

function loadTurnstile() {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script")
    script.src = SCRIPT
    script.async = true
    script.onload = () =>
      resolve((window as unknown as { turnstile: TurnstileApi }).turnstile)
    script.onerror = () => {
      script.remove()
      loading = undefined
      reject(new Error("Turnstile did not load"))
    }
    document.head.append(script)
  })
  return loading
}

/**
 * Cloudflare's check that a person is signing up. A token works once: give the
 * component a new `key` to get another.
 */
export function Turnstile({
  siteKey,
  onToken,
  onFail,
}: {
  siteKey: string
  onToken: (token: string | null) => void
  onFail: () => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const report = useEffectEvent(onToken)
  const fail = useEffectEvent(onFail)

  useEffect(() => {
    let widget: string | undefined
    let api: TurnstileApi | undefined
    let gone = false
    loadTurnstile().then(
      (loaded) => {
        if (gone || !container.current) return
        api = loaded
        widget = api.render(container.current, {
          sitekey: siteKey,
          size: "flexible",
          callback: (token) => report(token),
          "expired-callback": () => report(null),
          "error-callback": () => fail(),
        })
      },
      () => !gone && fail()
    )
    return () => {
      gone = true
      if (widget) api?.remove(widget)
    }
  }, [siteKey])

  // The widget is 65px high. Its place is kept, so nothing jumps.
  return <div ref={container} className="min-h-[65px]" />
}
