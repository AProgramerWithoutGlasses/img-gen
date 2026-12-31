package studio_test

import studio "github.com/AProgramerWithoutGlasses/img-gen/internal/studio"

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
)

func referencePNG() []byte {
	im := image.NewRGBA(image.Rect(0, 0, 5, 4))
	im.Set(1, 1, color.RGBA{B: 255, A: 255})
	var b bytes.Buffer
	_ = png.Encode(&b, im)
	return b.Bytes()
}

func TestTwoImageEditProtocol(t *testing.T) {
	for _, model := range []string{"gpt-image-2", "gpt-image-1.5", "gpt-image-2.5-sunburst", "gpt-image-2.6-sunburst", "gpt-image-2.6-flare"} {
		t.Run(model, func(t *testing.T) { testGPTTwoImageEditProtocol(t, model) })
	}
}

func testGPTTwoImageEditProtocol(t *testing.T, model string) {
	j := studio.Job{Mode: "edit", Model: model, Prompt: "把中间的小猫换成参考图里的小猫", Ratio: "auto", Resolution: "default", Input: testPNG(), InputMIME: "image/png", Reference: referencePNG(), ReferenceMIME: "image/png"}
	if err := studio.ValidateJob(&j); err != nil {
		t.Fatal(err)
	}
	if j.EffectivePrompt == j.Prompt || !strings.Contains(j.EffectivePrompt, "第一张图片是基础图") || !strings.Contains(j.EffectivePrompt, "第二张图片是参考图") || !strings.HasSuffix(j.EffectivePrompt, j.Prompt) {
		t.Fatal("missing explicit image roles or original instruction")
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/images/edits" {
			t.Error("wrong edit endpoint")
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
			return
		}
		defer r.MultipartForm.RemoveAll()
		files := r.MultipartForm.File["image[]"]
		if len(files) != 2 || len(r.MultipartForm.File) != 1 {
			t.Error("must send exactly two ordered image[] files")
			return
		}
		for i, want := range [][]byte{j.Input, j.Reference} {
			if files[i].Header.Get("Content-Type") != "image/png" {
				t.Error("image MIME must match the verified multipart protocol")
			}
			f, err := files[i].Open()
			if err != nil {
				t.Error(err)
				return
			}
			data, _ := io.ReadAll(f)
			f.Close()
			if !bytes.Equal(data, want) {
				t.Errorf("image %d lost bytes or role order", i)
			}
		}
		if r.FormValue("prompt") != j.EffectivePrompt || r.FormValue("model") != j.Model || len(r.MultipartForm.Value) != 2 {
			t.Error("wrong prompt or unverified fields")
		}
		jsonResponse(w, 200, map[string]any{"data": []any{map[string]string{"b64_json": base64.StdEncoding.EncodeToString(testPNG())}}})
	}))
	defer server.Close()
	p := studio.Provider{Base: server.URL, Key: "mock", Client: server.Client()}
	if _, err := p.Generate(context.Background(), j); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected one billed call, got %d", calls.Load())
	}
	jobs, err := studio.ExpandBatch(j, []studio.ModelSelection{{Model: j.Model, Count: 2}})
	if err != nil || len(jobs) != 2 || !bytes.Equal(jobs[1].Reference, j.Reference) {
		t.Fatal("batch lost second image", err)
	}
	j.Model = "unknown-model"
	if studio.ValidateJob(&j) == nil {
		t.Fatal("unknown dual-image model accepted")
	}
	j.Model = "gpt-image-2"
	j.Mode = "generate"
	if studio.ValidateJob(&j) == nil {
		t.Fatal("generation silently discards reference")
	}
}

func TestGeminiTwoImageEditProtocol(t *testing.T) {
	for _, model := range []string{"gemini-3.1-flash-image", "gemini-3-pro-image"} {
		t.Run(model, func(t *testing.T) { testGeminiTwoImageEditProtocol(t, model) })
	}
}

func testGeminiTwoImageEditProtocol(t *testing.T, model string) {
	j := studio.Job{Mode: "edit", Model: model, Prompt: "用参考图里的蓝色五边形替换橙色圆形", Ratio: "auto", Resolution: "default", Input: testPNG(), InputMIME: "image/png", Reference: referencePNG(), ReferenceMIME: "image/png"}
	if err := studio.ValidateJob(&j); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1beta/models/"+model+":generateContent" || r.Method != http.MethodPost {
			t.Error("Gemini editing must use the selected model's native route")
		}
		var request struct {
			Contents []struct {
				Parts []struct {
					Text       string `json:"text"`
					InlineData struct {
						Data string `json:"data"`
						MIME string `json:"mimeType"`
					} `json:"inlineData"`
				} `json:"parts"`
			} `json:"contents"`
			Config map[string]json.RawMessage `json:"generationConfig"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			return
		}
		if len(request.Contents) != 1 || len(request.Contents[0].Parts) != 3 {
			t.Error("must include instruction, base image, and reference image")
			return
		}
		parts := request.Contents[0].Parts
		if parts[0].Text != referenceEditPrompt+j.Prompt {
			t.Error("missing image role instructions")
		}
		for i, want := range [][]byte{j.Input, j.Reference} {
			data, err := base64.StdEncoding.DecodeString(parts[i+1].InlineData.Data)
			if err != nil || !bytes.Equal(data, want) || parts[i+1].InlineData.MIME != "image/png" {
				t.Errorf("image %d lost bytes, MIME, or role order", i)
			}
		}
		if len(request.Config) != 1 || string(request.Config["responseModalities"]) != `["TEXT","IMAGE"]` {
			t.Error("unexpected edit configuration")
		}
		jsonResponse(w, 200, map[string]any{"candidates": []any{map[string]any{"content": map[string]any{"parts": []any{map[string]any{"inlineData": map[string]string{"data": base64.StdEncoding.EncodeToString(testPNG())}}}}}}})
	}))
	defer server.Close()
	p := studio.Provider{Base: server.URL, Key: "mock", Client: server.Client()}
	result, err := p.Generate(context.Background(), j)
	if err != nil || len(result.Images) != 1 || calls.Load() != 1 {
		t.Fatal("native dual-image request failed or was retried", err)
	}
	jobs, err := studio.ExpandBatch(j, []studio.ModelSelection{{Model: "gpt-image-2", Count: 1}, {Model: j.Model, Count: 1}})
	if err != nil || len(jobs) != 2 || !bytes.Equal(jobs[1].Reference, j.Reference) {
		t.Fatal("mixed editing batch lost reference", err)
	}
}

func TestGeminiContentBlockIsReportedWithoutRetry(t *testing.T) {
	for _, reason := range []string{"PROHIBITED_CONTENT", "SAFETY", "IMAGE_SAFETY", "unknown-secret-reason"} {
		t.Run(reason, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				jsonResponse(w, 200, map[string]any{"candidates": []any{map[string]any{"finishReason": reason, "finishMessage": "secret upstream detail"}}})
			}))
			defer server.Close()
			p := studio.Provider{Base: server.URL, Key: "mock", Client: server.Client()}
			_, err := p.Generate(context.Background(), studio.Job{Model: "gemini-3.1-flash-image", Mode: "edit", Input: testPNG(), InputMIME: "image/png"})
			if err == nil || calls.Load() != 1 || strings.Contains(err.Error(), "secret") {
				t.Fatal("missing safe error or request was retried", err)
			}
			if reason == "PROHIBITED_CONTENT" && !strings.Contains(err.Error(), reason) {
				t.Fatal("content block reason was lost", err)
			}
		})
	}
}

func TestReferenceUploadValidation(t *testing.T) {
	for _, tc := range []struct {
		name      string
		Base, ref []byte
		duplicate bool
	}{
		{"missing base", nil, referencePNG(), false},
		{"invalid reference", testPNG(), []byte("not an image"), false},
		{"oversize reference", testPNG(), make([]byte, (12<<20)+1), false},
		{"duplicate reference", testPNG(), referencePNG(), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var body bytes.Buffer
			mw := multipart.NewWriter(&body)
			for k, v := range map[string]string{"mode": "edit", "model": "gpt-image-2", "prompt": "replace cat", "ratio": "auto", "resolution": "default", "count": "1"} {
				_ = mw.WriteField(k, v)
			}
			if tc.Base != nil {
				p, _ := mw.CreateFormFile("image", "base.png")
				_, _ = p.Write(tc.Base)
			}
			for i := 0; i < 1+boolInt(tc.duplicate); i++ {
				p, _ := mw.CreateFormFile("reference", "ref.png")
				_, _ = p.Write(tc.ref)
			}
			_ = mw.Close()
			a := &studio.App{Upstream: &studio.Provider{Key: "mock"}}
			r := httptest.NewRequest("POST", "/api/jobs", &body)
			r.Header.Set("Content-Type", mw.FormDataContentType())
			mockSession(t, a, r, "user")
			w := httptest.NewRecorder()
			a.Handler(fstest.MapFS{}).ServeHTTP(w, r)
			if w.Code != 400 {
				t.Fatalf("want 400 before DB work, got %d %s", w.Code, w.Body)
			}
		})
	}
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
