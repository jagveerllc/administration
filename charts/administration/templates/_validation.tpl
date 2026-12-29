{{- define "administration.validate" -}}
{{- $v := .Values -}}
{{- $np := $v.networkPolicy -}}
{{- $routes := $v.ingress -}}
{{- if and $v.staged (or $v.migrationOnly $routes.operator.enabled $routes.support.enabled $routes.internal.enabled) -}}
  {{- fail "Staging requires runtime workloads with all chart-managed Ingress routes disabled" -}}
{{- end -}}
{{- if and $v.supportSecret (or (eq $v.supportSecret $v.registrationSecret) (eq $v.supportSecret $v.migrationSecret)) -}}
  {{- fail "Support must have its own registration Secret" -}}
{{- end -}}
{{- if and $v.migrationSecret (eq $v.registrationSecret $v.migrationSecret) -}}
  {{- fail "migrationSecret must use a separate database owner registration" -}}
{{- end -}}
{{- if and (or $v.migrationOnly $v.hardened) (not $v.migrationSecret) -}}
  {{- fail "A separate migrationSecret is required" -}}
{{- end -}}
{{- if and $v.migrationOnly .Release.IsUpgrade -}}
  {{- fail "Use a fresh release for schema-only installation, never replace a serving release" -}}
{{- end -}}
{{- if and (or $routes.operator.enabled $routes.support.enabled $routes.internal.enabled) (not $v.hardened) -}}
  {{- fail "Chart-managed ingress requires hardened mode" -}}
{{- end -}}
{{- if $v.hardened -}}
  {{- if not (regexMatch "^[^[:space:]@]+@sha256:[0-9a-f]{64}$" $v.image) -}}
    {{- fail "hardened requires an immutable sha256 image digest" -}}
  {{- end -}}
  {{- if not $np.enabled -}}{{- fail "hardened requires networkPolicy.enabled" -}}{{- end -}}
{{- end -}}
{{- if and $routes.support.enabled (not $v.supportSecret) -}}
  {{- fail "Public ingress requires a separate Support workload" -}}
{{- end -}}
{{- range $name, $route := $routes -}}
  {{- if $route.enabled -}}
    {{- if or (not $route.host) (not $route.className) (not $route.tlsSecret) -}}
      {{- fail "Each enabled route requires a host, className and tlsSecret" -}}
    {{- end -}}
    {{- if has $route.tlsSecret (list $v.registrationSecret $v.migrationSecret $v.supportSecret) -}}
      {{- fail "TLS certificates must be separate from registrations" -}}
    {{- end -}}
    {{- if and (ne $name "internal") (not (regexMatch "/main[-.][a-zA-Z0-9_-]+[.]js" (join " " $route.assets))) -}}
      {{- fail "Browser ingress requires the exact built /main-HASH.js and other assets" -}}
    {{- end -}}
    {{- if and (ne $name "support") $routes.support.enabled (or (eq $route.host $routes.support.host) (eq $route.className $routes.support.className) (eq $route.tlsSecret $routes.support.tlsSecret)) -}}
      {{- fail "Public and private ingress need distinct hosts, classes and TLS Secrets" -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- if and $routes.operator.enabled $routes.internal.enabled (eq $routes.operator.host $routes.internal.host) -}}
  {{- if or (ne $routes.operator.className $routes.internal.className) (ne $routes.operator.tlsSecret $routes.internal.tlsSecret) -}}
    {{- fail "A shared private host must use the same ingress class and certificate" -}}
  {{- end -}}
{{- end -}}
{{- if $np.enabled -}}
  {{- if or (not $np.dnsEgress) (not $np.databaseEgress) -}}
    {{- fail "networkPolicy requires explicit dnsEgress and databaseEgress" -}}
  {{- end -}}
  {{- if and (not $v.migrationOnly) (or (not $np.operatorIngress) (not $np.operatorEgress) (and $v.supportSecret (not $np.supportIngress))) -}}
    {{- fail "Provide private operatorIngress, operatorEgress and separate supportIngress for enabled workloads" -}}
  {{- end -}}
  {{- range $group, $rules := omit $np "enabled" -}}
    {{- range $rule := $rules -}}
      {{- range $peer := default $rule.to $rule.from -}}
        {{- if and $peer.ipBlock (or $peer.podSelector $peer.namespaceSelector (hasSuffix "/0" $peer.ipBlock.cidr)) -}}
          {{- fail "Network policy peers must name specific destinations" -}}
        {{- end -}}
      {{- end -}}
      {{- range $port := $rule.ports -}}
        {{- if eq $group "dnsEgress" -}}
          {{- if ne (int $port.port) 53 -}}{{- fail "DNS rules must use port 53" -}}{{- end -}}
        {{- else if or (eq $port.protocol "UDP") (and (hasSuffix "Ingress" $group) (ne (int $port.port) 8080)) -}}
          {{- fail "Use TCP 8080 for ingress and TCP for application egress" -}}
        {{- end -}}
      {{- end -}}
    {{- end -}}
  {{- end -}}
  {{- range $probe := $np.probeIngress -}}
    {{- range $peer := $probe.from -}}
      {{- if or (not $peer.ipBlock) (not (regexMatch "/(32|128)$" $peer.ipBlock.cidr)) -}}
        {{- fail "Use individual health probe addresses only" -}}
      {{- end -}}
      {{- range $controller := concat $np.operatorIngress $np.supportIngress -}}
        {{- if has $peer $controller.from -}}{{- fail "Health probes cannot be ingress controllers" -}}{{- end -}}
      {{- end -}}
    {{- end -}}
  {{- end -}}
  {{- if $v.supportSecret -}}
    {{- range $private := $np.operatorIngress -}}
      {{- range $public := $np.supportIngress -}}
        {{- range $peer := $private.from -}}
          {{- if has $peer $public.from -}}{{- fail "Separate public and private ingress controller peers" -}}{{- end -}}
        {{- end -}}
      {{- end -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- end -}}
