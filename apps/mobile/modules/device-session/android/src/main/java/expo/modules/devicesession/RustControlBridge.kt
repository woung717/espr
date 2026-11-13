package expo.modules.devicesession

internal object RustControlBridge {
    init {
        System.loadLibrary("espr_control")
    }
    external fun call(input: String): String
}
