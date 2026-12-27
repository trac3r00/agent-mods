#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "omo_chat.h"

#define ESP_OK 0
#define pdTRUE 1
#define pdMS_TO_TICKS(n) (n)
#define VOICE_MIC_RATE 16000
#define VOICE_PLAYER_RATE 16000
#define ESP_LOGI(...) ((void)0)
#define ESP_LOGW(...) ((void)0)

typedef int TickType_t;
typedef enum { EVT_PRESS, EVT_RELEASE } voice_evt_t;
enum { LED_VOICE_IDLE, LED_VOICE_LISTENING, LED_VOICE_TRANSCRIBING, LED_VOICE_THINKING, LED_VOICE_BUFFERING, LED_VOICE_SPEAKING, LED_VOICE_ERROR };

extern int64_t host_clock_us;
int64_t esp_timer_get_time(void);
static void *s_events;
static unsigned s_reads;
static bool s_released;

static int xQueueReceive(void *queue, voice_evt_t *event, int wait)
{
    (void)queue; (void)wait;
    if (s_released || s_reads < 20) return 0;
    s_released = true;
    *event = EVT_RELEASE;
    return pdTRUE;
}
static int voice_board_mic_start(void) { s_reads = 0; s_released = false; return ESP_OK; }
static void voice_board_mic_stop(void) {}
static size_t voice_board_mic_read(int16_t *pcm, size_t frames, int *peak)
{
    memset(pcm, 0, frames * sizeof(*pcm));
    *peak = 0;
    s_reads++;
    host_clock_us += 20000;
    return frames;
}
static void voice_player_begin(void) {}
static void voice_player_write(const int16_t *pcm, size_t frames) { (void)pcm; (void)frames; }
static void voice_player_end(void) {}
static bool voice_player_wait(int timeout) { (void)timeout; return true; }
static void voice_player_stop(void) {}
static bool voice_player_started(void) { return false; }
static void led_status_set_voice(int state) { (void)state; }
static void led_status_set_level(float level) { (void)level; }

#include "caller_under_test.c"

void host_run_refused_turn(void) { run_turn(); }
