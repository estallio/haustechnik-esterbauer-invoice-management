// The bundled setup page: asks for the server address, or says that the server is not reachable.
// The address is checked and stored in Rust (src-tauri/src/commands.rs).
const { invoke } = window.__TAURI__.core

const byId = (id) => document.getElementById(id)
const addressView = byId('address-view')
const offlineView = byId('offline-view')
const addressInput = byId('address')

let state

function showAddress() {
  offlineView.hidden = true
  addressView.hidden = false
  const change = state.address !== null
  byId('address-title').textContent = change ? 'Server ändern' : 'Mit dem Server verbinden'
  byId('address-message').textContent = ''
  byId('cancel').hidden = !change
  addressInput.value = state.address ?? ''
  addressInput.select()
  addressInput.focus()
}

function showOffline(message) {
  addressView.hidden = true
  offlineView.hidden = false
  byId('offline-title').textContent = 'Server nicht erreichbar'
  byId('offline-address').textContent = state.address ?? ''
  byId('offline-message').textContent = message
}

/** Disables the buttons while a command runs; resolves with the error message, or with `undefined` on success. */
async function run(button, label, command, args) {
  const buttons = [...document.querySelectorAll('button')]
  const text = button.textContent
  for (const b of buttons) b.disabled = true
  button.textContent = label
  try {
    await invoke(command, args)
    return undefined
  } catch (error) {
    return String(error)
  } finally {
    for (const b of buttons) b.disabled = false
    button.textContent = text
  }
}

async function retry() {
  byId('offline-message').textContent = ''
  const error = await run(byId('retry'), 'Verbinde …', 'retry')
  if (error) showOffline(error)
}

addressView.addEventListener('submit', async (event) => {
  event.preventDefault()
  byId('address-message').textContent = ''
  const error = await run(byId('connect'), 'Prüfe …', 'connect', { address: addressInput.value })
  if (error) {
    byId('address-message').textContent = error
    addressInput.focus()
  }
})

byId('change').addEventListener('click', showAddress)
byId('retry').addEventListener('click', () => void retry())
byId('cancel').addEventListener('click', () => {
  // "Server ändern" in the menu: back to the web app. From the "not reachable" page: back to that page.
  if (state.mode === 'change' && state.canCancel) void invoke('cancel_setup')
  else showOffline('')
})

state = await invoke('setup_state')
if (state.address === null || state.mode === 'first' || state.mode === 'change') {
  showAddress()
} else if (state.mode === 'connecting') {
  showOffline('')
  byId('offline-title').textContent = 'Verbindung wird aufgebaut'
  await retry()
} else {
  showOffline('Bitte Internetverbindung prüfen. Läuft der Server, hilft „Erneut versuchen“.')
}
