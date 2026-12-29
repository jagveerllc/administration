{{- define "administration.pod" -}}
automountServiceAccountToken: false
securityContext:
  runAsNonRoot: true
  runAsUser: 1654
  runAsGroup: 1654
  fsGroup: 1654
  seccompProfile:
    type: RuntimeDefault
containers:
  - name: administration
    image: {{ required "Set image to your built Administration image" .values.image | quote }}
    {{- if .migrate }}
    args: ["migrate"]
    {{- else }}
    ports:
      - name: http
        containerPort: 8080
    startupProbe:
      httpGet: { path: /health/live, port: http }
      timeoutSeconds: 3
      periodSeconds: 3
      failureThreshold: 30
    readinessProbe:
      httpGet: { path: /health/ready, port: http }
      timeoutSeconds: 5
      periodSeconds: 10
      failureThreshold: 3
    livenessProbe:
      httpGet: { path: /health/live, port: http }
      timeoutSeconds: 3
      periodSeconds: 15
      failureThreshold: 4
    {{- end }}
    securityContext:
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: true
      capabilities:
        drop: ["ALL"]
    resources:
      {{- toYaml .values.resources | nindent 6 }}
    env:
      - name: ADMINISTRATION_SURFACE
        value: {{ if .public }}support{{ else }}operator{{ end }}
      {{- if and .values.staged (not .migrate) }}
      - name: ADMINISTRATION_STAGED
        value: "true"
      {{- end }}
      - name: ADMINISTRATION_CONFIG
        value: /config/registration.json
    volumeMounts:
      - { name: registration, mountPath: /config, readOnly: true }
      - { name: tmp, mountPath: /tmp }
volumes:
  - name: registration
    secret:
      secretName: {{ .secret | quote }}
      defaultMode: 0440
      items:
        - { key: registration.json, path: registration.json }
  - name: tmp
    emptyDir: { sizeLimit: 64Mi }
{{- end }}
