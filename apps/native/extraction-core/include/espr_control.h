#ifndef ESPR_CONTROL_H
#define ESPR_CONTROL_H
#ifdef __cplusplus
extern "C" {
#endif
char *espr_core_call(const char *input);
void espr_core_free(char *value);
#ifdef __cplusplus
}
#endif
#endif
