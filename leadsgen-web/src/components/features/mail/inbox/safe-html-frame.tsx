export function SafeHtmlFrame({ srcDoc }: { srcDoc: string }) {
  return (
    <div className="h-[60vh] min-h-40 resize-y overflow-hidden rounded-md border bg-white">
      <iframe
        title="Message content"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        className="size-full bg-white"
      />
    </div>
  )
}
