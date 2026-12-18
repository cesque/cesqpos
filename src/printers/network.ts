import { connect, type Socket } from 'node:net'

import type { Callback, EscPosPrinter } from './printer.js'

export class EscPosNetwork implements EscPosPrinter {
    host: string
    port: number
    socket?: Socket = undefined

    constructor(host?: string, port?: number) {
        this.host = host ?? '127.0.0.1'
        this.port = port ?? 9100
    }

    open(callback?: Callback) {
        const cb = callback ?? this.logError

        if (this.socket) {
            cb(new Error(`tried to open connection, but it is already open`))
            return
        }

        const socket = connect(this.port, this.host)
        this.socket = socket

        const onConnectError = (e: Error) => cb(e)

        socket.once('error', onConnectError)
        socket.once('connect', () => {
            socket.off('error', onConnectError)
            cb()
        })

        // errors are passed to the callback of whichever `open`, `write` or `close` is pending;
        // this listener only stops node from throwing on an unhandled `error` event
        socket.on('error', () => {})

        socket.once('close', () => {
            if (this.socket === socket) this.socket = undefined
        })
    }

    write(data: Uint8Array, callback?: Callback) {
        const cb = callback ?? this.logError

        if (!this.socket) {
            cb(new Error(`tried to write, but connection is not open`))
            return
        }

        this.socket.write(data, cb)
    }

    close(callback?: Callback) {
        const cb = callback ?? this.logError
        const socket = this.socket

        this.socket = undefined

        if (!socket) {
            cb()
            return
        }

        socket.end(cb)
    }

    logError(e: any) {
        if (e) console.error(e)
    }
}
