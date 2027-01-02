/**
 * Mail server for the installation check (.github/workflows/install.yml): accepts every mail and appends it to a file.
 * Usage: node scripts/fake-mail-server.mjs <address> <port> <file>
 */
import { appendFileSync } from 'node:fs';
import net from 'node:net';

const [address, port, file] = process.argv.slice(2);
net.createServer((socket) => {
  let buffer = '';
  let inMessage = false;
  socket.setEncoding('latin1');
  socket.on('error', () => socket.destroy());
  socket.write('220 test\r\n');
  socket.on('data', (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (inMessage) {
        appendFileSync(file, `${line}\n`, 'latin1');
        if (line !== '.') continue;
        inMessage = false;
      }
      const command = line.slice(0, 4).toUpperCase();
      if (command === 'DATA') inMessage = true;
      socket.write(command === 'DATA' ? '354 go on\r\n' : command === 'QUIT' ? '221 bye\r\n' : '250 ok\r\n');
      if (command === 'QUIT') socket.end();
    }
  });
}).listen(Number(port), address, () => console.log(`Listening on ${address}:${port}`));
