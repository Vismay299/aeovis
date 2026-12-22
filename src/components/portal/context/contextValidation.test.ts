import test from "node:test";
import assert from "node:assert/strict";
import {
  competitorDomainError,
  isHostname,
  keyPageUrlError,
} from "./contextValidation.ts";

test("isHostname accepts public hostnames and refuses the rest", () => {
  for (const host of ["example.com", "shop.example.co.uk", "xn--mnchen-3ya.de", "a-b.io"]) {
    assert.equal(isHostname(host), true, host);
  }
  for (const host of ["localhost", "example", "192.168.0.1", "-bad.com", "bad-.com", "exa mple.com", "example.c0m", "example.1"]) {
    assert.equal(isHostname(host), false, host);
  }
});

test("competitorDomainError accepts domains and full website addresses", () => {
  for (const value of ["competitor.com", "www.competitor.com", "https://www.thesouledstore.com/", "http://Rival.Example.org/path", "  rival.io  "]) {
    assert.equal(competitorDomainError(value), null, value);
  }
});

test("competitorDomainError rejects text that is not a domain", () => {
  for (const value of ["not a domain!!!", "javascript:alert(1)", "competitor", "10.0.0.1", "ftp://files.example.com", "mailto:x@example.com", "https://user:pass@example.com"]) {
    assert.equal(
      competitorDomainError(value),
      "Enter a website domain, like competitor.com.",
      value,
    );
  }
});

test("competitorDomainError leaves an empty field to the required check", () => {
  assert.equal(competitorDomainError(""), null);
  assert.equal(competitorDomainError("   "), null);
});

test("keyPageUrlError accepts http(s) URLs and scheme-less host paths", () => {
  for (const value of [
    "example.com/pricing",
    "https://example.com/pricing?ref=nav",
    "http://www.example.com",
    "example.com:8080/docs",
    "shop.example.co.uk/collections/blinds#top",
  ]) {
    assert.equal(keyPageUrlError(value), null, value);
  }
});

test("keyPageUrlError rejects scripts, other schemes and non-addresses", () => {
  for (const value of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<b>x</b>",
    "ftp://example.com/file",
    "not a url",
    "pricing",
    "https://localhost/pricing",
  ]) {
    assert.match(keyPageUrlError(value) ?? "", /^Enter a page address/, value);
  }
});

test("keyPageUrlError asks for the domain on a bare path", () => {
  assert.equal(
    keyPageUrlError("/pricing"),
    "Include the site's domain, like example.com/pricing.",
  );
  assert.equal(keyPageUrlError(""), null);
});
