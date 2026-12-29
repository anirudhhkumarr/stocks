import { useRef, useState, useEffect } from 'react';
import { Upload, History, X } from 'lucide-react';

const W2_DEBOUNCE_MS = 1000;

const formatShortMonthYear = (dateStr) => {
  if (!dateStr) return '';
  const [y, m] = dateStr.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[(m || 1) - 1]} ${y}`;
};

const Toolbar = ({
  w2Income,
  setW2Income,
  files,
  onFileUpload,
  onFileRemove,
  transactionFiles = {},
  onTransactionUpload,
  onTransactionRemove,
  txSummary,
  mfCsvFile = null,
  onMFCsvRemove
}) => {
  const fileInputRef = useRef(null);
  const txFileInputRef = useRef(null);
  const w2TimerRef = useRef(null);
  const [localW2Income, setLocalW2Income] = useState(() => (w2Income ? String(w2Income) : ''));
  const localW2Ref = useRef(localW2Income);
  localW2Ref.current = localW2Income;

  useEffect(() => {
    if (w2TimerRef.current) return;
    const parsedLocal = parseFloat(localW2Ref.current) || 0;
    if (w2Income !== parsedLocal) {
      setLocalW2Income(w2Income ? String(w2Income) : '');
    }
  }, [w2Income]);

  useEffect(() => {
    return () => {
      if (w2TimerRef.current) clearTimeout(w2TimerRef.current);
    };
  }, []);

  const handleW2Change = (e) => {
    const raw = e.target.value;
    setLocalW2Income(raw);
    if (w2TimerRef.current) clearTimeout(w2TimerRef.current);
    w2TimerRef.current = setTimeout(() => {
      w2TimerRef.current = null;
      setW2Income(parseFloat(raw) || 0);
    }, W2_DEBOUNCE_MS);
  };

  const handleFileChange = (e) => {
    const selectedFiles = Array.from(e.target.files);
    if (selectedFiles.length > 0) {
      onFileUpload(selectedFiles);
    }
    e.target.value = '';
  };

  const handleTxFileChange = (e) => {
    const selectedFiles = Array.from(e.target.files);
    if (selectedFiles.length > 0 && onTransactionUpload) {
      onTransactionUpload(selectedFiles);
    }
    e.target.value = '';
  };

  const metaByFile = new Map((txSummary?.filesMeta || []).map(m => [m.filename, m]));

  return (
    <div className="actions-toolbar">
      <div className="actions-group">
        <div className="w2-input-wrapper">
          <input
            type="number"
            id="w2Income"
            value={localW2Income}
            onChange={handleW2Change}
            placeholder="e.g. 500000"
            min="0"
            className="toolbar-input"
          />
        </div>
        <div className="file-upload-wrapper">
          <input
            type="file"
            id="csvInput"
            multiple
            accept=".csv"
            className="file-input"
            ref={fileInputRef}
            onChange={handleFileChange}
            style={{ display: 'none' }}
          />
          <label
            htmlFor="csvInput"
            className="toolbar-btn"
            title="Upload per-symbol open lots CSVs (e.g. AAPL.csv) or mf.csv"
          >
            <Upload size={18} className="icon" />
            <span className="text">Upload Lots CSVs</span>
          </label>
        </div>
        <div className="file-upload-wrapper">
          <input
            type="file"
            id="txCsvInput"
            multiple
            accept=".csv"
            className="file-input"
            ref={txFileInputRef}
            onChange={handleTxFileChange}
            style={{ display: 'none' }}
          />
          <label
            htmlFor="txCsvInput"
            className="toolbar-btn"
            title="Upload partial Schwab or U.S. Bank transaction history CSVs for accurate Portfolio History and XIRR"
          >
            <History size={18} className="icon" />
            <span className="text">Upload Transactions</span>
          </label>
        </div>
      </div>

      <div id="activeFiles" className="file-chips">
        {Object.keys(files).map((filename) => (
          <div key={filename} className="file-chip">
            <span className="name">{filename}</span>
            <button
              className="remove-btn"
              onClick={() => onFileRemove(filename)}
              title="Remove file"
            >
              <X size={14} />
            </button>
          </div>
        ))}
        {Object.keys(transactionFiles).map((filename) => {
          const meta = metaByFile.get(filename);
          const rangeLabel = meta?.startDate && meta?.endDate
            ? `${formatShortMonthYear(meta.startDate)} – ${formatShortMonthYear(meta.endDate)}`
            : meta?.error || 'Pending';
          const tooltip = meta?.error
            ? meta.error
            : `${meta?.broker || 'Broker'} • ${meta?.effectiveRows || 0} trades/divs${meta?.duplicateRows ? ` (${meta.duplicateRows} deduped)` : ''} • ${rangeLabel}`;

          return (
            <div key={`tx-${filename}`} className={`file-chip tx-chip${meta?.error ? ' tx-error' : ''}`} title={tooltip}>
              <span className="tx-badge">{meta?.broker || 'TX'}</span>
              <span className="name">{filename}</span>
              <button
                className="remove-btn"
                onClick={() => onTransactionRemove && onTransactionRemove(filename)}
                title="Remove transaction file"
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
        {mfCsvFile?.filename && (
          <div className="file-chip mf-chip" title="Mutual Funds CSV loaded into the Mutual Funds tab">
            <span className="mf-badge">MF</span>
            <span className="name">{mfCsvFile.filename}</span>
            <button
              className="remove-btn"
              onClick={() => onMFCsvRemove && onMFCsvRemove()}
              title="Remove mutual funds file"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default Toolbar;
