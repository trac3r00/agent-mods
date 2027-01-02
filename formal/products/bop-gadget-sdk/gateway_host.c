#include <assert.h>
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "omo_chat.h"
#include "omo_chat_gateway.h"
#include "omo_state.h"
#include "omo_voice_proto.h"
#include "noise_credit.h"
#include "noise_terminal_trace.h"
#include "cJSON.h"

#define CONFIG_OMO_GATEWAY_VOICE 1
#define ESP_OK 0
#define pdTRUE 1
#define pdPASS 1
#define portMAX_DELAY 0
#define pdMS_TO_TICKS(n) (n)
#define MALLOC_CAP_SPIRAM 0
#define MALLOC_CAP_8BIT 0
#define ESP_LOGI(...) ((void)0)
#define ESP_LOGW(...) ((void)0)
#define ESP_LOGE(...) ((void)0)
#define portMUX_INITIALIZER_UNLOCKED 0
#define portENTER_CRITICAL(lock) ((void)(lock))
#define portEXIT_CRITICAL(lock) ((void)(lock))
#define INCLUDE_uxTaskGetStackHighWaterMark 1

typedef void *SemaphoreHandle_t;
typedef void *QueueHandle_t;
typedef void *TaskHandle_t;
typedef int portMUX_TYPE;
typedef void (*omo_link_req_cb)(void *, int, const uint8_t *, size_t, bool);

typedef struct {
    size_t capacity, item_size, depth;
    unsigned turns[16];
    unsigned char items[16][128];
} host_queue_t;

int64_t host_clock_us;
bool host_updating;
static host_queue_t s_host_queue;
static unsigned s_turn_number;
static bool s_accepted, s_lost, s_foreign, s_link_full;
static omo_link_req_cb s_reply;
static void *s_reply_ctx;

static bool is_terminal(const void *event);

static QueueHandle_t xQueueCreate(int capacity, size_t item_size)
{
    assert(capacity <= 16 && item_size <= 128);
    s_host_queue.capacity = capacity;
    s_host_queue.item_size = item_size;
    return &s_host_queue;
}

static int xQueueSend(QueueHandle_t handle, const void *event, int wait)
{
    host_queue_t *queue = handle;
    assert(wait == 0);
    if (queue->depth == queue->capacity) {
        s_lost |= s_accepted && is_terminal(event);
        return 0;
    }
    queue->turns[queue->depth] = s_turn_number;
    memcpy(queue->items[queue->depth++], event, queue->item_size);
    return pdTRUE;
}

static int xQueueReceive(QueueHandle_t handle, void *event, int wait)
{
    host_queue_t *queue = handle;
    assert(wait == 0);
    if (!queue->depth) return 0;
    memcpy(event, queue->items[0], queue->item_size);
    s_foreign |= s_accepted && queue->turns[0] != s_turn_number;
    queue->depth--;
    memmove(queue->items, queue->items + 1, queue->depth * sizeof(queue->items[0]));
    memmove(queue->turns, queue->turns + 1, queue->depth * sizeof(queue->turns[0]));
    return pdTRUE;
}

static void xQueueReset(QueueHandle_t handle) { ((host_queue_t *)handle)->depth = 0; }
static SemaphoreHandle_t xSemaphoreCreateMutex(void) { return calloc(1, sizeof(int)); }
static void xSemaphoreTake(SemaphoreHandle_t mutex, int wait)
{
    (void)wait;
    assert(!*(int *)mutex);
    *(int *)mutex = 1;
}
static void xSemaphoreGive(SemaphoreHandle_t mutex)
{
    assert(*(int *)mutex);
    *(int *)mutex = 0;
}
static void vTaskDelay(int ticks) { host_clock_us += ticks * 1000LL; }
static void vTaskDelete(void *task) { (void)task; }
static TaskHandle_t xTaskGetCurrentTaskHandle(void) { return &s_host_queue; }
static void xTaskNotifyGive(TaskHandle_t task) { (void)task; }
static unsigned ulTaskNotifyTake(int clear, int ticks) { (void)clear; (void)ticks; return 1; }
static unsigned uxTaskGetStackHighWaterMark(TaskHandle_t task) { (void)task; return 1; }
static int xTaskCreate(void (*run)(void *), const char *name, int stack, void *arg, int priority, TaskHandle_t *task)
{
    (void)run; (void)name; (void)stack; (void)arg; (void)priority; (void)task;
    return 0;
}
static int xTaskCreateWithCaps(void (*run)(void *), const char *name, int stack, void *arg, int priority, TaskHandle_t *task, int caps)
{
    (void)caps;
    return xTaskCreate(run, name, stack, arg, priority, task);
}
static void *heap_caps_malloc(size_t size, int caps) { (void)caps; return malloc(size); }
int64_t esp_timer_get_time(void) { return host_clock_us; }

bool ota_activity_acquire(void) { return !host_updating; }
void ota_activity_release(void) {}
bool omo_link_req_ready(void) { return true; }
bool omo_link_hatch_linked(void) { return true; }
bool omo_wifi_connected(void) { return true; }
bool omo_settings_speaker_on(void) { return false; }
int64_t omo_link_req_open(const char *verb, const char *path, const char *const *headers, bool end, omo_link_req_cb reply, void *ctx)
{
    (void)verb; (void)path; (void)headers; (void)end;
    s_reply = reply;
    s_reply_ctx = ctx;
    return 1;
}
bool omo_link_req_send(int64_t id, const void *data, size_t len, bool end, int wait)
{
    (void)id; (void)data; (void)len; (void)end; (void)wait;
    return !s_link_full;
}
void omo_link_req_cancel(int64_t id) { (void)id; }
noise_ctrl_credit_disposition_t omo_link_req_return_credit(int64_t id, uint32_t generation, const void *data, size_t len)
{
    (void)id; (void)generation; (void)data; (void)len;
    return NOISE_CREDIT_ADMITTED;
}
void omo_link_req_credit_stats(noise_ctrl_credit_stats_t *out) { memset(out, 0, sizeof(*out)); }
void omo_link_req_terminal_trace(noise_terminal_trace *out) { memset(out, 0, sizeof(*out)); }
void omo_state_set_mode(omo_mode_t mode) { (void)mode; }
omo_mode_t omo_state_mode(float *secs) { (void)secs; return OMO_MODE_IDLE; }
void omo_state_set_asleep(bool asleep) { (void)asleep; }
void omo_state_set_caption(const char *format, ...) { (void)format; }
bool omo_hatch_caption_at(const char *text, size_t at, char *out, size_t cap)
{
    (void)at;
    strlcpy(out, text, cap);
    return *text != 0;
}
void omo_hatch_tail_words(const char *text, char *out, size_t cap) { strlcpy(out, text, cap); }
void omo_hatch_console(const char *type, const char *text, const char *fields, ...) { (void)type; (void)text; (void)fields; }
static void omo_audio_power(bool on) { (void)on; }
static void omo_audio_set_volume(int value) { (void)value; }
static int omo_audio_read(int16_t *pcm, size_t frames) { memset(pcm, 0, frames * 2); return ESP_OK; }
static int omo_audio_write(const int16_t *pcm, size_t frames) { (void)pcm; (void)frames; return ESP_OK; }

#include "gateway_under_test.c"

static bool is_terminal(const void *event)
{
    omo_hatch_ev_t type = ((const ev_t *)event)->type;
    return type == OMO_HATCH_EV_DONE || type == OMO_HATCH_EV_ERROR;
}

static const char *s_caller = "idle";
static bool s_text_sent;
static unsigned s_last_error_turn;

static bool caller_is(const char *name) { return !strcmp(s_caller, name); }

static void reply(char kind, const char *payload)
{
    uint8_t record[32] = { (uint8_t)kind };
    size_t len = strlen(payload);
    assert(len + 4 <= sizeof(record));
    record[3] = (uint8_t)len;
    memcpy(record + 4, payload, len);
    s_reply(s_reply_ctx, 200, record, len + 4, false);
}

void host_next_turn(bool accepted)
{
    s_turn_number++;
    s_accepted = accepted;
    s_text_sent = false;
}

unsigned host_front_turn(void) { return s_host_queue.depth ? s_host_queue.turns[0] : 0; }
unsigned host_turn(void) { return s_turn_number; }
unsigned host_depth(void) { return (unsigned)s_host_queue.depth; }
void host_run_refused_turn(void);

static void begin(bool refused)
{
    if (!caller_is("idle")) return;
    host_next_turn(!refused);
    host_updating = refused;
    omo_hatch_turn_begin();
    host_updating = false;
    s_caller = refused ? "refused" : "recording";
}

static void poll_once(void)
{
    if (!caller_is("waiting") && !caller_is("failed")) return;
    char text[EV_TEXT];
    omo_hatch_ev_t event = omo_hatch_turn_event(text, sizeof(text));
    if (event == OMO_HATCH_EV_REPLY) s_text_sent = true;
    s_text_sent |= s_turn.reply_sent;
    if (event != OMO_HATCH_EV_DONE && event != OMO_HATCH_EV_ERROR) return;
    int16_t pcm;
    if (event == OMO_HATCH_EV_DONE) omo_hatch_turn_read(&pcm, 1, 0);
    s_caller = "idle";
}

static bool perform(const char *step)
{
    bool open = caller_is("waiting") && !s_rx.done && !s_rx.dead;
    if (!strcmp(step, "begin")) begin(false);
    else if (!strcmp(step, "beginRefused")) begin(true);
    else if (!strcmp(step, "uploadStalls")) {
        if (!caller_is("recording")) return true;
        static const int16_t pcm[STAGE_BYTES / 2];
        s_link_full = true;
        omo_hatch_turn_audio(pcm, STAGE_BYTES / 2);
        s_link_full = false;
        s_caller = "refused";
    } else if (!strcmp(step, "release")) {
        if (!caller_is("recording") && !caller_is("refused")) return true;
        omo_hatch_turn_end();
        s_caller = caller_is("recording") ? "waiting" : "failed";
    } else if (!strcmp(step, "heardArrives")) { if (open && !s_rx.heard_ready) reply(OMO_VOICE_HEARD, "synthetic"); }
    else if (!strcmp(step, "textArrives")) { if (open && !s_rx.text_ready) reply(OMO_VOICE_TEXT, "synthetic"); }
    else if (!strcmp(step, "doneArrives")) { if (open) reply(OMO_VOICE_DONE, ""); }
    else if (!strcmp(step, "connectionDies")) { if (open) s_reply(s_reply_ctx, -1, NULL, 0, true); }
    else if (!strcmp(step, "pageIsRead")) { if (caller_is("waiting") && s_text_sent) host_clock_us += 1000000; }
    else if (!strcmp(step, "poll")) poll_once();
    else if (!strcmp(step, "cancel")) {
        if (caller_is("idle")) return true;
        omo_hatch_turn_cancel();
        s_caller = "idle";
    } else if (!strcmp(step, "reset")) {
        omo_hatch_turn_cancel();
        s_caller = "idle";
        s_accepted = s_lost = s_foreign = s_text_sent = false;
    } else if (!strcmp(step, "refusedCaller")) {
        host_next_turn(false);
        host_updating = true;
        s_last_error_turn = host_depth() ? host_front_turn() : host_turn();
        host_run_refused_turn();
        host_updating = false;
    } else return false;
    return true;
}

static const char *flag(bool value) { return value ? "true" : "false"; }

static void print_state(void)
{
    bool waiting = caller_is("waiting");
    bool page_read = waiting && s_turn.reply_sent && read_at(host_clock_us) >= strlen(s_rx.text);
    printf("{\"caller\":\"%s\",\"accepted\":%s,\"depth\":%u,\"lost\":%s,\"foreign\":%s,"
           "\"heardIn\":%s,\"textIn\":%s,\"ending\":\"%s\",\"pageRead\":%s,\"behind\":%u}\n",
           s_caller, flag(s_accepted), host_depth(), flag(s_lost), flag(s_foreign),
           flag(waiting && s_rx.heard_ready), flag(waiting && s_rx.text_ready),
           !waiting ? "none" : s_rx.done ? "done" : s_rx.dead ? "dead" : "none", flag(page_read),
           s_last_error_turn ? host_turn() - s_last_error_turn : 0);
    fflush(stdout);
}

int main(void)
{
    char step[64];
    omo_hatch_start();
    while (fgets(step, sizeof(step), stdin)) {
        step[strcspn(step, "\n")] = 0;
        if (!perform(step)) {
            fprintf(stderr, "Unknown step: %s\n", step);
            return 3;
        }
        print_state();
    }
    return 0;
}
