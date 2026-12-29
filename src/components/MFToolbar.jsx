import { useRef } from 'react';
import { Upload, X } from 'lucide-react';
import { parseMFCSV } from '../utils/mfUtils';

const MFToolbar = ({ mfCsvFile = null, onMFCsvUpload, onMFCsvRemove }) => {
    const fileInputRef = useRef(null);

    const handleFileChange = (e) => {
        const file = e.target.files?.[0];
        if (!file || !onMFCsvUpload) return;

        const reader = new FileReader();
        reader.onload = (ev) => {
            const content = ev.target?.result;
            if (typeof content !== 'string') return;
            const parsed = parseMFCSV(content);
            if (parsed.length === 0) {
                alert('No valid mutual fund rows found in CSV. Expected columns: Fund, Yahoo Symbol, Amount.');
                return;
            }
            onMFCsvUpload({ filename: file.name, content });
        };
        reader.onerror = (err) => {
            console.error('Error reading mutual funds file:', file.name, err);
        };
        reader.readAsText(file);
        e.target.value = '';
    };

    return (
        <div className="actions-toolbar">
            <div className="actions-group">
                <div className="file-upload-wrapper">
                    <input
                        type="file"
                        id="mfCsvInput"
                        accept=".csv,.tsv"
                        className="file-input"
                        ref={fileInputRef}
                        onChange={handleFileChange}
                        style={{ display: 'none' }}
                    />
                    <label
                        htmlFor="mfCsvInput"
                        className="toolbar-btn primary"
                        title="Upload mf.csv with Fund, Yahoo Symbol, and Amount columns"
                    >
                        <Upload size={18} className="icon" />
                        <span className="text">Upload MF CSV</span>
                    </label>
                </div>
            </div>

            {mfCsvFile?.filename && (
                <div className="file-chips">
                    <div className="file-chip mf-chip" title="Mutual Funds CSV">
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
                </div>
            )}
        </div>
    );
};

export default MFToolbar;
