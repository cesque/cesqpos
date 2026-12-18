import type { Callback, EscPosPrinter } from './printer.js'

export class EscPosHttp implements EscPosPrinter {
    url: string
    private chunks?: Uint8Array<ArrayBuffer>[] = undefined

    constructor(url?: string) {
        this.url = url ?? 'http://127.0.0.1:9101/print'
    }

    open(callback?: Callback) {
        const cb = callback ?? this.logError

        if (this.chunks) {
            cb(new Error(`tried to open connection, but it is already open`))
            return
        }

        this.chunks = []
        cb()
    }

    write(data: Uint8Array, callback?: Callback) {
        const cb = callback ?? this.logError

        if (!this.chunks) {
            cb(new Error(`tried to write, but connection is not open`))
            return
        }

        this.chunks.push(new Uint8Array(data))
        cb()
    }

    close(callback?: Callback) {
        const cb = callback ?? this.logError
        const chunks = this.chunks

        this.chunks = undefined

        if (!chunks?.length) {
            cb()
            return
        }

        fetch(this.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: new Blob(chunks),
        }).then(
            response => cb(response.ok ? undefined : new Error(`printer responded ${response.status} ${response.statusText}`)),
            cb,
        )
    }

    logError(e: any) {
        if (e) console.error(e)
    }
}
