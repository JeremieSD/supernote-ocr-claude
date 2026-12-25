package dev.snocr.plugin

import android.os.IBinder
import android.os.Parcel

/**
 * Supernote draws ink through a system service, whatever window is in front.
 * Without this, a pen used on the plugin's screens writes on the notebook
 * behind them.
 *
 * Adapted from SuperHubOne (MIT), which found this call: see plugin/NOTICE.md.
 */
object PenLock {
    private const val NO_WRITING = 19999
    private const val AS_THE_APP_SET_IT = 18888

    /** Returns false when this Supernote doesn't have the service. */
    fun set(locked: Boolean): Boolean = try {
        val service = Class.forName("android.os.ServiceManager")
            .getMethod("getService", String::class.java)
            .invoke(null, "service_myservice") as IBinder?
        service != null && send(service, if (locked) NO_WRITING else AS_THE_APP_SET_IT)
    } catch (e: Exception) {
        false
    }

    private fun send(service: IBinder, code: Int): Boolean {
        val data = Parcel.obtain()
        val reply = Parcel.obtain()
        return try {
            data.writeInterfaceToken("android.demo.IMyService")
            data.writeString("superNoteNote")
            // One rectangle at 0,0 whose width and height are the code.
            intArrayOf(1, 0, 0, code, code, 0).forEach(data::writeInt)
            service.transact(1, data, reply, 0)
        } finally {
            data.recycle()
            reply.recycle()
        }
    }
}
