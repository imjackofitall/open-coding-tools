package main

// The chef's signed request. Every write the chef signs is one CLI verb carrying one envelope,
//
//	{"envelope": {operation, destination, verb, request, time}, "signature": HEX}
//
// signed with the chef's Ed25519 key over "jstack-chef-request-v1\x00" and the RFC 8785 canonical JSON of the
// envelope. destination is the kitchen's ID, or "account" for a write to the owner account. time is Unix seconds and
// must be within a minute of jstack's clock. jstack checks the signature against .git/jstack/owner.pub of the code
// checkout the route resolved, never against a key the request carries.
//
// This file is shared by source link with the executive chef's go-core, so it holds no type of either package.

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strconv"
	"time"
	"unicode/utf8"
)

const chefRequestDomain = "jstack-chef-request-v1\x00"

// What the chef signed. Request is canonical JSON once verified.
type chefEnvelopeSigned struct {
	Operation   string          `json:"operation"`
	Destination string          `json:"destination"`
	Verb        string          `json:"verb"`
	Request     json.RawMessage `json:"request"`
	Time        int64           `json:"time"`
}

type chefSignedWire struct {
	Envelope  chefEnvelopeSigned `json:"envelope"`
	Signature string             `json:"signature"`
}

// A refusal changed nothing. The CLI answers it with exit 3.
type refusal struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Fix     string `json:"fix"`
}

func (r refusal) Error() string { return r.Message }

func refuse(code, message, fix string) error { return refusal{code, message, fix} }

// The bytes the chef's key signs.
func chefEnvelopePayload(e chefEnvelopeSigned) ([]byte, error) {
	raw, err := json.Marshal(e)
	if err != nil {
		return nil, err
	}
	canonical, err := canonicalJSON(raw)
	if err != nil {
		return nil, err
	}
	return append([]byte(chefRequestDomain), canonical...), nil
}

// Signs an envelope with sign, which holds the chef's key, and returns the wire form.
func chefSign(e chefEnvelopeSigned, sign func([]byte) ([]byte, error)) ([]byte, error) {
	payload, err := chefEnvelopePayload(e)
	if err != nil {
		return nil, err
	}
	signature, err := sign(payload)
	if err != nil {
		return nil, err
	}
	return json.Marshal(chefSignedWire{e, hex.EncodeToString(signature)})
}

// Verifies a signed envelope for verb against the chef's public key, owner. The caller checks the destination, since
// only the route knows which kitchen or account it writes.
func chefVerify(owner ed25519.PublicKey, input []byte, verb string, now time.Time) (chefEnvelopeSigned, error) {
	var wire chefSignedWire
	unsigned := refuse("unsigned", "The request is not one signed chef envelope",
		"Sign it with the chef's key: run the verb with --owner ACCOUNT, or send {envelope, signature} as the display does.")
	if strictDecode(input, &wire) != nil || wire.Signature == "" || wire.Envelope.Operation == "" || len(wire.Envelope.Request) == 0 {
		return chefEnvelopeSigned{}, unsigned
	}
	e := wire.Envelope
	if e.Verb != verb {
		return e, refuse("wrong-verb", fmt.Sprintf("The envelope is signed for %q, not %q", e.Verb, verb), "Sign a new envelope for "+verb+".")
	}
	if skew := now.Sub(time.Unix(e.Time, 0)); skew > time.Minute || skew < -time.Minute {
		return e, refuse("stale-request", "The envelope's signed time is more than a minute from jstack's clock",
			"Check the Mac's clock, then sign the request again with the same operation ID.")
	}
	canonical, err := canonicalJSON(e.Request)
	if err != nil {
		return e, refuse("bad-request", "The request has no canonical JSON form: "+err.Error(), "Send strings, integers, booleans, arrays and objects only.")
	}
	e.Request = canonical
	signature, err := hex.DecodeString(wire.Signature)
	payload, perr := chefEnvelopePayload(e)
	if err != nil || perr != nil || !ed25519.Verify(owner, payload, signature) {
		return e, refuse("bad-signature", "The envelope is not signed by this kitchen's chef key",
			"Sign it with the Keychain account that holds this checkout's owner key.")
	}
	return e, nil
}

// Decodes exactly one JSON value into out, refusing unknown fields and trailing data.
func strictDecode(data []byte, out any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return err
	}
	if _, err := dec.Token(); err != io.EOF {
		return errors.New("trailing data")
	}
	return nil
}

// RFC 8785 for the values a request holds: objects, arrays, strings, booleans, null and integers within ±(2^53-1).
// A value with no single canonical form, such as a fraction, an exponent or a repeated key, is an error.
func canonicalJSON(data []byte) ([]byte, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var out bytes.Buffer
	if err := canonicalValue(dec, &out); err != nil {
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errors.New("trailing data")
	}
	return out.Bytes(), nil
}

func canonicalValue(dec *json.Decoder, out *bytes.Buffer) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	switch v := tok.(type) {
	case json.Delim:
		if v == '[' {
			out.WriteByte('[')
			for i := 0; dec.More(); i++ {
				if i > 0 {
					out.WriteByte(',')
				}
				if err := canonicalValue(dec, out); err != nil {
					return err
				}
			}
			out.WriteByte(']')
		} else {
			members := map[string][]byte{}
			var keys []string
			for dec.More() {
				key, err := dec.Token()
				if err != nil {
					return err
				}
				name := key.(string)
				if _, dup := members[name]; dup {
					return fmt.Errorf("key %q is repeated", name)
				}
				var member bytes.Buffer
				if err := canonicalValue(dec, &member); err != nil {
					return err
				}
				members[name] = member.Bytes()
				keys = append(keys, name)
			}
			// RFC 8785 orders keys by their UTF-16 code units.
			sort.Slice(keys, func(i, j int) bool { return utf16Less(keys[i], keys[j]) })
			out.WriteByte('{')
			for i, k := range keys {
				if i > 0 {
					out.WriteByte(',')
				}
				canonicalString(k, out)
				out.WriteByte(':')
				out.Write(members[k])
			}
			out.WriteByte('}')
		}
		_, err = dec.Token()
		return err
	case string:
		canonicalString(v, out)
	case json.Number:
		n, err := strconv.ParseInt(string(v), 10, 64)
		if err != nil || n > 1<<53-1 || n < -(1<<53-1) {
			return fmt.Errorf("number %s is not an integer within ±(2^53-1)", v)
		}
		out.WriteString(strconv.FormatInt(n, 10))
	case bool:
		out.WriteString(strconv.FormatBool(v))
	case nil:
		out.WriteString("null")
	}
	return nil
}

func canonicalString(s string, out *bytes.Buffer) {
	out.WriteByte('"')
	for _, r := range s {
		switch {
		case r == '"' || r == '\\':
			out.WriteByte('\\')
			out.WriteRune(r)
		case r == '\b':
			out.WriteString(`\b`)
		case r == '\t':
			out.WriteString(`\t`)
		case r == '\n':
			out.WriteString(`\n`)
		case r == '\f':
			out.WriteString(`\f`)
		case r == '\r':
			out.WriteString(`\r`)
		case r < 0x20:
			fmt.Fprintf(out, `\u%04x`, r)
		default:
			out.WriteRune(r)
		}
	}
	out.WriteByte('"')
}

func utf16Less(a, b string) bool {
	for a != "" && b != "" {
		ra, na := utf8.DecodeRuneInString(a)
		rb, nb := utf8.DecodeRuneInString(b)
		if ra != rb {
			return utf16Key(ra) < utf16Key(rb)
		}
		a, b = a[na:], b[nb:]
	}
	return a == "" && b != ""
}

// A rune's first UTF-16 code unit, which decides its order: supplementary runes sort by their high surrogate.
func utf16Key(r rune) rune {
	if r >= 0x10000 {
		return 0xD800 + (r-0x10000)>>10
	}
	return r
}
