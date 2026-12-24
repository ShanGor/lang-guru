package com.languageguru.speakmate

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.security.KeyChain
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class CertificateArgs {
    lateinit var der: List<Int>
}

@TauriPlugin
class CertificatePlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun install(invoke: Invoke) {
        val args = invoke.parseArgs(CertificateArgs::class.java)
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Android 11+ requires the user to select the root from Settings.
            val file = java.io.File(activity.getExternalFilesDir(null), "SpeakMate.cer")
            file.writeBytes(args.der.map { it.toByte() }.toByteArray())
            Intent(Settings.ACTION_SECURITY_SETTINGS)
        } else {
            KeyChain.createInstallIntent().apply {
                putExtra(KeyChain.EXTRA_NAME, "SpeakMate")
                putExtra(KeyChain.EXTRA_CERTIFICATE, args.der.map { it.toByte() }.toByteArray())
            }
        }
        activity.startActivity(intent)
        invoke.resolve()
    }
}
