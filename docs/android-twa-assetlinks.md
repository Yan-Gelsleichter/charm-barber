# Valores pendentes no assetlinks.json (app Android / TWA)

O arquivo `public/.well-known/assetlinks.json` ainda está com valores de
preenchimento (placeholders) porque essas informações só existem depois de
criar o app Android de verdade. **Antes de publicar o app na Play Store**,
troque os dois valores abaixo pelos de verdade:

## 1. `package_name`

O nome do pacote do app Android (ex.: `br.com.appbarbearias.app`), escolhido
na hora de gerar o app (TWA/Bubblewrap). Use o mesmo valor na variável de
ambiente `VITE_ANDROID_PACKAGE_NAME` (veja `.env.example`) — os dois precisam
ser idênticos.

## 2. `sha256_cert_fingerprints`

A "impressão digital" do certificado usado para assinar o app. Ela aparece:

- No Google Play Console, em **Configuração do app → Integridade do app →
  Assinatura de app**, no campo "Certificado de assinatura do app" (depois
  de enviar o app pela primeira vez); ou
- Rodando `keytool -list -v -keystore sua-chave.keystore` no arquivo de
  chave usado para assinar o app, e copiando o valor de `SHA256`.

Depois de trocar os dois valores, o arquivo fica acessível publicamente em
`https://www.appbarbearias.com.br/.well-known/assetlinks.json` — é assim que
o Android confirma, na instalação do app, que o site e o app são da mesma
empresa (e some a barra de endereço do navegador dentro do app).
