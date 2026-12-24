package com.languageguru.langguru

import android.graphics.Color
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams

class MainActivity : TauriActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        val lightBars = SystemBarStyle.light(Color.TRANSPARENT, Color.BLACK)
        enableEdgeToEdge(statusBarStyle = lightBars, navigationBarStyle = lightBars)
        super.onCreate(savedInstanceState)
        window.decorView.setBackgroundColor(Color.WHITE)
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        val safeArea = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            val bounds = insets.getInsets(safeArea)
            view.updateLayoutParams<ViewGroup.MarginLayoutParams> {
                setMargins(bounds.left, bounds.top, bounds.right, bounds.bottom)
            }
            // The margins already account for the bars. Keep keyboard insets available to WebView.
            WindowInsetsCompat.Builder(insets).setInsets(safeArea, Insets.NONE).build()
        }
    }
}
