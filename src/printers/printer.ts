export type Callback = (e?: any) => void

/** a connection to an esc/pos printer. every callback is called exactly once, with an error if the operation failed */
export interface EscPosPrinter {
    /** `write` and `close` can be called straight away, without waiting for this to call back */
    open(callback?: Callback): void
    write(data: Uint8Array, callback?: Callback): void
    close(callback?: Callback): void
}
