# Printscreen Project

Pequeno servidor web que gera screenshots (Desktop + Mobile) em alta qualidade a partir de uma URL.

Funcionalidades
- Envie uma URL via formulário web
- Receba um arquivo ZIP contendo `desktop.png` e `mobile.png`
- Usamos Puppeteer (Chromium) com deviceScaleFactor alto para máxima qualidade

Requisitos
- Node.js (>=14)
- Espaço para baixar os navegadores do Playwright durante `npm install` (alguns MBs)

Instalação (PowerShell)

```powershell
# dentro da pasta do projeto
cd 'C:\Users\Aleph\Documents\GitHub\printscreen-project'
npm install
# observe que o Puppeteer fará o download do Chromium na primeira instalação
npm start
```

Uso
- Abra o navegador em http://localhost:3000
- Cole a URL e clique em "Gerar screenshots"
- O download de `screenshots.zip` começará automaticamente contendo `desktop.png` e `mobile.png`

Notas técnicas
- Desktop: viewport 1920x1080 com deviceScaleFactor = 3
- Mobile: emulação do iPhone 13 com deviceScaleFactor = 3
- As imagens geradas são PNGs (sem perda)

Problemas comuns
- Se as capturas falharem, verifique se o servidor tem acesso à internet e se a URL está correta.
- Para sites que bloqueiam headless/automação, pode ser necessário ajustar user-agent ou headers.

Próximos passos possíveis
- Adicionar opção de captura full-page
- Fornecer formato JPG com qualidade controlável
- Autenticação para sites privados

