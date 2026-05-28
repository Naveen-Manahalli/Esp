/*
 * Smart Vision Doorbell - ESP32-CAM Firmware
 * 
 * This sketch runs on an ESP32-CAM module and:
 * 1. Streams live MJPEG video on port 81
 * 2. Captures a photo when the doorbell button (GPIO 13) is pressed
 * 3. Uploads the captured photo to the Node.js server
 * 
 * Wiring:
 *   - Doorbell button: GPIO 13 -> GND (uses internal pull-up)
 *   - Built-in LED (flash): GPIO 4
 * 
 * Board: AI Thinker ESP32-CAM
 */

#include "esp_camera.h"
#include <WiFi.h>
#include <HTTPClient.h>
#include "esp_http_server.h"

// ===== CONFIGURATION - UPDATE THESE =====
const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";
const char* serverUrl = "http://YOUR_SERVER_IP:3000/api/capture";

// ===== PIN DEFINITIONS (AI Thinker ESP32-CAM) =====
#define PWDN_GPIO_NUM     32
#define RESET_GPIO_NUM    -1
#define XCLK_GPIO_NUM      0
#define SIOD_GPIO_NUM     26
#define SIOC_GPIO_NUM     27
#define Y9_GPIO_NUM       35
#define Y8_GPIO_NUM       34
#define Y7_GPIO_NUM       39
#define Y6_GPIO_NUM       36
#define Y5_GPIO_NUM       21
#define Y4_GPIO_NUM       19
#define Y3_GPIO_NUM       18
#define Y2_GPIO_NUM        5
#define VSYNC_GPIO_NUM    25
#define HREF_GPIO_NUM     23
#define PCLK_GPIO_NUM     22

#define FLASH_LED_PIN      4
#define DOORBELL_PIN      13

// ===== GLOBALS =====
httpd_handle_t stream_httpd = NULL;
httpd_handle_t camera_httpd = NULL;
volatile bool doorbellPressed = false;
unsigned long lastDebounce = 0;
const unsigned long debounceDelay = 2000; // 2 second debounce

// ===== DOORBELL INTERRUPT =====
void IRAM_ATTR doorbellISR() {
  unsigned long now = millis();
  if (now - lastDebounce > debounceDelay) {
    doorbellPressed = true;
    lastDebounce = now;
  }
}

// ===== MJPEG STREAM HANDLER =====
#define PART_BOUNDARY "123456789000000000000987654321"
static const char* _STREAM_CONTENT_TYPE = "multipart/x-mixed-replace;boundary=" PART_BOUNDARY;
static const char* _STREAM_BOUNDARY = "\r\n--" PART_BOUNDARY "\r\n";
static const char* _STREAM_PART = "Content-Type: image/jpeg\r\nContent-Length: %u\r\n\r\n";

static esp_err_t stream_handler(httpd_req_t *req) {
  camera_fb_t *fb = NULL;
  esp_err_t res = ESP_OK;
  char part_buf[64];

  res = httpd_resp_set_type(req, _STREAM_CONTENT_TYPE);
  if (res != ESP_OK) return res;

  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");

  while (true) {
    fb = esp_camera_fb_get();
    if (!fb) {
      Serial.println("Camera capture failed");
      res = ESP_FAIL;
    } else {
      size_t hlen = snprintf(part_buf, 64, _STREAM_PART, fb->len);
      res = httpd_resp_send_chunk(req, _STREAM_BOUNDARY, strlen(_STREAM_BOUNDARY));
      if (res == ESP_OK)
        res = httpd_resp_send_chunk(req, part_buf, hlen);
      if (res == ESP_OK)
        res = httpd_resp_send_chunk(req, (const char *)fb->buf, fb->len);
      esp_camera_fb_return(fb);
    }
    if (res != ESP_OK) break;
  }
  return res;
}

// ===== SINGLE CAPTURE HANDLER =====
static esp_err_t capture_handler(httpd_req_t *req) {
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) {
    httpd_resp_send_500(req);
    return ESP_FAIL;
  }

  httpd_resp_set_type(req, "image/jpeg");
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  httpd_resp_set_hdr(req, "Content-Disposition", "inline; filename=capture.jpg");
  esp_err_t res = httpd_resp_send(req, (const char *)fb->buf, fb->len);
  esp_camera_fb_return(fb);
  return res;
}

// ===== START CAMERA SERVERS =====
void startCameraServer() {
  // Stream server on port 81
  httpd_config_t config = HTTPD_DEFAULT_CONFIG();
  config.server_port = 81;
  config.ctrl_port = 32769;

  httpd_uri_t stream_uri = {
    .uri       = "/stream",
    .method    = HTTP_GET,
    .handler   = stream_handler,
    .user_ctx  = NULL
  };

  if (httpd_start(&stream_httpd, &config) == ESP_OK) {
    httpd_register_uri_handler(stream_httpd, &stream_uri);
    Serial.println("Stream server started on port 81");
  }

  // Capture server on port 80
  config.server_port = 80;
  config.ctrl_port = 32768;

  httpd_uri_t capture_uri = {
    .uri       = "/capture",
    .method    = HTTP_GET,
    .handler   = capture_handler,
    .user_ctx  = NULL
  };

  if (httpd_start(&camera_httpd, &config) == ESP_OK) {
    httpd_register_uri_handler(camera_httpd, &capture_uri);
    Serial.println("Capture server started on port 80");
  }
}

// ===== UPLOAD IMAGE TO SERVER =====
void uploadCaptureToServer() {
  // Flash LED on
  digitalWrite(FLASH_LED_PIN, HIGH);
  delay(100);

  camera_fb_t *fb = esp_camera_fb_get();
  
  digitalWrite(FLASH_LED_PIN, LOW);

  if (!fb) {
    Serial.println("Failed to capture image");
    return;
  }

  Serial.printf("Captured image: %u bytes\n", fb->len);

  if (WiFi.status() == WL_CONNECTED) {
    HTTPClient http;
    http.begin(serverUrl);
    http.setTimeout(10000);

    // Build multipart form data
    String boundary = "----ESP32CAMBoundary";
    String head = "--" + boundary + "\r\n"
                  "Content-Disposition: form-data; name=\"image\"; filename=\"doorbell.jpg\"\r\n"
                  "Content-Type: image/jpeg\r\n\r\n";
    String tail = "\r\n--" + boundary + "--\r\n";

    uint32_t totalLen = head.length() + fb->len + tail.length();
    uint8_t *payload = (uint8_t *)malloc(totalLen);
    
    if (payload) {
      memcpy(payload, head.c_str(), head.length());
      memcpy(payload + head.length(), fb->buf, fb->len);
      memcpy(payload + head.length() + fb->len, tail.c_str(), tail.length());

      http.addHeader("Content-Type", "multipart/form-data; boundary=" + boundary);
      int httpCode = http.POST(payload, totalLen);

      if (httpCode > 0) {
        Serial.printf("Upload response: %d\n", httpCode);
        String response = http.getString();
        Serial.println(response);
      } else {
        Serial.printf("Upload failed: %s\n", http.errorToString(httpCode).c_str());
      }

      free(payload);
    } else {
      Serial.println("Failed to allocate memory for upload");
    }

    http.end();
  } else {
    Serial.println("WiFi not connected, cannot upload");
  }

  esp_camera_fb_return(fb);
}

// ===== SETUP =====
void setup() {
  Serial.begin(115200);
  Serial.println("\n===== Smart Vision Doorbell =====");

  // Flash LED
  pinMode(FLASH_LED_PIN, OUTPUT);
  digitalWrite(FLASH_LED_PIN, LOW);

  // Doorbell button with pull-up
  pinMode(DOORBELL_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(DOORBELL_PIN), doorbellISR, FALLING);

  // Camera config
  camera_config_t config;
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer   = LEDC_TIMER_0;
  config.pin_d0       = Y2_GPIO_NUM;
  config.pin_d1       = Y3_GPIO_NUM;
  config.pin_d2       = Y4_GPIO_NUM;
  config.pin_d3       = Y5_GPIO_NUM;
  config.pin_d4       = Y6_GPIO_NUM;
  config.pin_d5       = Y7_GPIO_NUM;
  config.pin_d6       = Y8_GPIO_NUM;
  config.pin_d7       = Y9_GPIO_NUM;
  config.pin_xclk     = XCLK_GPIO_NUM;
  config.pin_pclk     = PCLK_GPIO_NUM;
  config.pin_vsync    = VSYNC_GPIO_NUM;
  config.pin_href     = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn     = PWDN_GPIO_NUM;
  config.pin_reset    = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  config.grab_mode    = CAMERA_GRAB_LATEST;

  // Use higher resolution if PSRAM is available
  if (psramFound()) {
    config.frame_size   = FRAMESIZE_VGA;  // 640x480
    config.jpeg_quality = 12;
    config.fb_count     = 2;
    config.fb_location  = CAMERA_FB_IN_PSRAM;
    Serial.println("PSRAM found, using VGA resolution");
  } else {
    config.frame_size   = FRAMESIZE_CIF;  // 400x296
    config.jpeg_quality = 15;
    config.fb_count     = 1;
    config.fb_location  = CAMERA_FB_IN_DRAM;
    Serial.println("No PSRAM, using CIF resolution");
  }

  // Init camera
  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("Camera init failed: 0x%x\n", err);
    ESP.restart();
    return;
  }
  Serial.println("Camera initialized");

  // Adjust sensor settings
  sensor_t *s = esp_camera_sensor_get();
  s->set_brightness(s, 1);
  s->set_contrast(s, 1);
  s->set_saturation(s, 0);

  // Connect WiFi
  WiFi.begin(ssid, password);
  WiFi.setSleep(false);
  Serial.print("Connecting to WiFi");
  
  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 30) {
    delay(500);
    Serial.print(".");
    attempts++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nWiFi connected!");
    Serial.print("ESP32-CAM IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nWiFi connection failed! Restarting...");
    ESP.restart();
  }

  // Start camera servers
  startCameraServer();

  Serial.println("\n--- Ready ---");
  Serial.printf("Stream: http://%s:81/stream\n", WiFi.localIP().toString().c_str());
  Serial.printf("Capture: http://%s/capture\n", WiFi.localIP().toString().c_str());
  Serial.printf("Server: %s\n", serverUrl);
  Serial.println("Press the doorbell button (GPIO 13) to capture & upload\n");

  // Blink LED to indicate ready
  for (int i = 0; i < 3; i++) {
    digitalWrite(FLASH_LED_PIN, HIGH);
    delay(100);
    digitalWrite(FLASH_LED_PIN, LOW);
    delay(100);
  }
}

// ===== LOOP =====
void loop() {
  if (doorbellPressed) {
    doorbellPressed = false;
    Serial.println("\n🔔 DOORBELL PRESSED!");
    uploadCaptureToServer();
  }
  delay(10);
}
