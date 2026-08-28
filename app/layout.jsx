import './globals.css';

export const metadata = {
  title: 'Талантлар базаси',
  description: 'Ходимлар ва талантлар жадвали',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  viewportFit: 'cover',
};

export default function RootLayout({ children }) {
  return (
    <html lang="uz">
      <body>{children}</body>
    </html>
  );
}
