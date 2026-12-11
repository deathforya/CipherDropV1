export default function Brand() {
  return (
    <div className="app-logo">
      <img src={(process.env.PUBLIC_URL || "") + "/logo192.png"} width="38" height="38" alt="" />
      <span>CipherDrop</span>
    </div>
  );
}
