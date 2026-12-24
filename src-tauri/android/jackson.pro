# Tauri initializes Jackson at startup. Android's Enum.getEnumConstants()
# looks up values() by reflection, so R8 must retain the method and its name.
-keepclassmembers enum com.fasterxml.jackson.** {
    public static **[] values();
}
