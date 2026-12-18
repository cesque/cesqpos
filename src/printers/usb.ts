import { usb, findByIds, OutEndpoint, type Device } from 'usb'

import type { Callback, EscPosPrinter } from './printer.js'

export class EscPosUSB implements EscPosPrinter {
    device?: Device = undefined
    endpoint?: OutEndpoint = undefined

    private onDetach = (device: Device) => {
        if (device === this.device) {
            this.device = undefined
            this.endpoint = undefined
        }
    }

    constructor(vid?: number, pid?: number) {
        const tm88iv = {
            vendor: 0x4b8,
            product: 0x202
        }

        this.device = findByIds(
            vid ?? tm88iv.vendor,
            pid ?? tm88iv.product,
        )

        usb.on('detach', this.onDetach)
    }

    open(callback?: Callback) {
        const cb = callback ?? this.logError

        if (!this.device) {
            cb(new Error(`tried to open device, but device is not set`))
            return
        }

        try {
            this.device.open()
        } catch (e) {
            cb(e)
            return
        }

        if (!this.device.interfaces) {
            cb(new Error(`selected device has no interfaces to open`))
            return
        }

        let claimError: unknown

        for (const iface of this.device.interfaces) {
            try {
                iface.claim()
            } catch (e) {
                claimError = e
                continue
            }

            const endpoint = iface.endpoints.find(x => x instanceof OutEndpoint)

            if (endpoint) {
                this.endpoint = endpoint
                cb()
                return
            }
        }

        cb(claimError ?? new Error(`couldn't find endpoint from device`))
    }

    write(data: Uint8Array, callback?: Callback) {
        const cb = callback ?? this.logError

        if (!this.endpoint) {
            cb(new Error(`tried to write, but endpoint is not set`))
            return
        }

        this.endpoint.transfer(Buffer.from(data.buffer, data.byteOffset, data.byteLength), cb)
    }

    close(callback?: Callback) {
        const cb = callback ?? this.logError

        usb.off('detach', this.onDetach)
        this.endpoint = undefined

        if (!this.device) {
            cb()
            return
        }

        try {
            this.device.close()
        } catch (e) {
            cb(e)
            return
        }

        cb()
    }

    logError(e: any) {
        if (e) console.error(e)
    }
}
