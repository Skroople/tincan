/** A notification for one chat. A click on it shows the window and opens that chat. */
export function notify(chat: string, title: string, body: string) {
  const note = new Notification(title, { body, silent: true, tag: chat })
  note.onclick = () => {
    void window.tincan.showWindow()
    window.dispatchEvent(new CustomEvent('open-chat', { detail: chat }))
  }
  void window.tincan.askAttention()
}
