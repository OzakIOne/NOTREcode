package main

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

const helperSignaturePrefix = "notrecode-approved-command helper 1\n"

func helperFingerprint(pub ed25519.PublicKey) string {
	sum := sha256.Sum256(pub)
	return hex.EncodeToString(sum[:])
}

func approverFingerprint(der []byte) string {
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:])
}

// codeInGroupsOfFour prints a 64-character hex fingerprint as sixteen groups
// of four characters.
func codeInGroupsOfFour(fingerprint string) string {
	groups := make([]string, 0, len(fingerprint)/4)
	for i := 0; i+4 <= len(fingerprint); i += 4 {
		groups = append(groups, fingerprint[i:i+4])
	}
	return strings.Join(groups, " ")
}

func newHelperKey() (ed25519.PrivateKey, error) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return priv, nil
}

// parseApproverDER decodes a P-256 public key from PKIX DER bytes.
func parseApproverDER(der []byte) (*ecdsa.PublicKey, error) {
	pub, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, errors.New("approver key is not a valid public key")
	}
	ec, ok := pub.(*ecdsa.PublicKey)
	if !ok || ec.Curve != elliptic.P256() {
		return nil, errors.New("approver key must be an ECDSA P-256 public key")
	}
	return ec, nil
}

// parseApproverPublic parses the base64 PKIX DER text stored in approver.pub.
func parseApproverPublic(text string) (*ecdsa.PublicKey, []byte, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return nil, nil, errors.New("approver public key is empty")
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return nil, nil, errors.New("approver public key has whitespace")
	}
	der, err := base64.StdEncoding.Strict().DecodeString(trimmed)
	if err != nil {
		return nil, nil, errors.New("approver public key is not plain base64")
	}
	pub, err := parseApproverDER(der)
	if err != nil {
		return nil, nil, err
	}
	return pub, der, nil
}

func signHelperRequest(priv ed25519.PrivateKey, requestBytes []byte) []byte {
	msg := make([]byte, 0, len(helperSignaturePrefix)+len(requestBytes))
	msg = append(msg, helperSignaturePrefix...)
	msg = append(msg, requestBytes...)
	return ed25519.Sign(priv, msg)
}

func verifyApproval(pub *ecdsa.PublicKey, requestBytes, signatureDER []byte) bool {
	if pub == nil || len(signatureDER) == 0 {
		return false
	}
	digest := sha256.Sum256(requestBytes)
	return ecdsa.VerifyASN1(pub, digest[:], signatureDER)
}

func decodeSignature(text string) ([]byte, error) {
	if text == "" {
		return nil, errors.New("signature is empty")
	}
	if strings.ContainsAny(text, " \t\r\n") {
		return nil, errors.New("signature has whitespace")
	}
	sig, err := base64.StdEncoding.Strict().DecodeString(text)
	if err != nil {
		return nil, fmt.Errorf("signature is not plain base64: %w", err)
	}
	if len(sig) == 0 {
		return nil, errors.New("signature is empty")
	}
	return sig, nil
}
