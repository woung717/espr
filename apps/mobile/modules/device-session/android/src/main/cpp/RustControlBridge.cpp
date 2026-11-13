#include <jni.h>
#include "espr_control.h"
extern "C" JNIEXPORT jstring JNICALL
Java_expo_modules_devicesession_RustControlBridge_call(JNIEnv *env, jobject, jstring input) {
    const char *text = env->GetStringUTFChars(input, nullptr);
    if (text == nullptr) return nullptr;
    char *result = espr_core_call(text);
    env->ReleaseStringUTFChars(input, text);
    jstring output = env->NewStringUTF(result);
    espr_core_free(result);
    return output;
}
