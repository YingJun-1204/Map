// 仅 Tauri 注入 IPC。浏览器和 Electron 继续走现有接口。
type Invoke = <T>(cmd: string, args: object, options?: {headers: Record<string,string>}) => Promise<T>
type Status = { enabled: boolean; status: string; currentVersion?: string; version?: string }
type FileRef = { name: string; token: string }
type Reply = { bookState?:{current:{id:number}}; footprints?:unknown[]; raw?: unknown; reverseData?: unknown }
const host = window as Window & { __TAURI_INTERNALS__?: {invoke: Invoke}; manjiDesktop?: unknown }
const invoke = host.__TAURI_INTERNALS__?.invoke

if (invoke) {
  const desktop = (action: string, remember = false) => invoke('desktop', {action, remember})
  let askClose = () => {}
  let notify = (_state: Status) => {}
  const status = (action: string) => invoke<Status>('updates', {action})
  let running: Promise<Status> | undefined
  let checked = false
  function check() {
    checked = true
    if (!running) {
      notify({enabled: true, status:'checking'})
      running = status('check').catch(() => ({enabled:true, status:'error'}))
        .then(state => { notify(state); return state }).finally(() => {running = undefined})
    }
    return running
  }
  const binary = async (file: Blob, task: string) =>
    invoke<ArrayBuffer>('photo', new Uint8Array(await file.arrayBuffer()), {headers:{'x-task':task}})
  host.manjiDesktop = {
    isDesktop: true,
    mediaOrigin: 'http://manji.localhost',
    readClipboardText: () => navigator.clipboard.readText(),
    console: () => desktop('console'),
    prefs: {getKeyNoticeShown: () => desktop('notice'), markKeyNoticeShown: () => desktop('mark')},
    onCloseRequest(cb: () => void) { askClose = cb },
    askClose: () => askClose(),
    protectExit: (busy: boolean) => desktop(busy ? "protect" : "unprotect"),
    answerClose: ({action, remember}: {action:string; remember:boolean}) => desktop(action,remember),
    updates: {getState: () => status('state'), check, install: () => invoke('updates',{action:'install'}),
      onStateChange(cb: typeof notify) {notify = cb}},
    progress: (s: Status) => notify(s),
    async request(path:string, method:string, book?: number, body?: unknown, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const tokens: string[] = []
      try {
        if (body instanceof FormData) {
          const form: Record<string, string | FileRef[]> = {}
          for (const [key, val] of body) {
            if (typeof val === 'string') form[key] = val
            else {
              const token = await invoke<string>('stage',new Uint8Array(await val.arrayBuffer()))
              tokens.push(token)
              const files = (form[key] ??= []) as FileRef[]
              files.push({name:val.name, token})
            }
          }
          body = form
        }
        if (path === '/api/footprints' && method === 'GET' && book) {
          const bytes = await invoke<ArrayBuffer>('snapshot',{book})
          signal?.throwIfAborted()
          return JSON.parse(new TextDecoder().decode(bytes))
        }
        const result = await invoke<Reply | ArrayBuffer>('request',{path,method,book:book ?? null,body:body ?? {}})
        signal?.throwIfAborted()
        if (result instanceof ArrayBuffer) return JSON.parse(new TextDecoder().decode(result))
        if (result.raw || result.reverseData) return (await import('./nativePlaces.js')).normalize(result,path)
        return result
      } catch (err) {
        if (tokens.length) await invoke('discard',{tokens}).catch(() => {})
        if (err instanceof Error) throw err
        throw Object.assign(new Error((err as {error?:string})?.error || '本地操作失败'),err)
      }
    },
    async resize(file: File, thumb: boolean) {
      const bytes = await binary(file,thumb?'thumb':'image')
      return bytes.byteLength ? new File([bytes],file.name.replace(/\.[^.]+$/,'')+'.jpg',{type:'image/jpeg'}) : file
    },
    // 一批至多 32 张，优先读取前 4 KiB，APP1 较大时补齐该段。
    async batchExif(files: File[]) {
      const headers = await Promise.all(files.map(async file => {
        if (file.type !== 'image/jpeg') return new Uint8Array()
        const head = new Uint8Array(await file.slice(0,4096).arrayBuffer())
        const view = new DataView(head.buffer)
        for (let p = 2; p + 4 <= head.length && head[p] === 255;) {
          const end = p + 2 + view.getUint16(p+2)
          if (head[p+1] === 225 && head[p+4] === 69 && head[p+5] === 120) {
            return end <= head.length ? head.subarray(0,end) : new Uint8Array(await file.slice(0,end).arrayBuffer())
          }
          if (head[p+1] === 218) break
          p = end
        }
        return head
      }))
      const buf = new Uint8Array(headers.reduce((n,h) => n+4+h.length,0))
      const view = new DataView(buf.buffer)
      let offset = 0
      for (const h of headers) {
        view.setUint32(offset,h.length,true)
        buf.set(h,offset+4)
        offset += 4+h.length
      }
      const result = await invoke<ArrayBuffer>('photo',buf,{headers:{'x-task':'batch'}})
      return JSON.parse(new TextDecoder().decode(result))
    },
    async exif(file: File) {
      if (file.type !== 'image/jpeg') return null
      try { return JSON.parse(new TextDecoder().decode(await binary(file.slice(0,131072),'exif'))) }
      catch { return null }
    }
  }
  status('state').then(s => {if (s.enabled) setTimeout(() => { if (!checked) check() }, 10000)})
}
export {}
