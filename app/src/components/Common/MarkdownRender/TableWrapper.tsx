import React from 'react';
import { useTranslation } from 'react-i18next';
import { Table, TableHeader, TableBody, TableColumn, TableRow, TableCell } from "@heroui/react";
import { Pagination } from "@heroui/react";

function hasMergedCells(children: React.ReactNode): boolean {
  return React.Children.toArray(children).some(child => {
    if (!React.isValidElement<React.HTMLProps<HTMLTableCellElement>>(child)) return false;
    if (child.type === 'td' || child.type === 'th') {
      return Number(child.props.colSpan) > 1 || Number(child.props.rowSpan) > 1;
    }
    return hasMergedCells(child.props.children);
  });
}

export const TableWrapper = ({ children }: { children?: React.ReactNode }) => {
  const { t } = useTranslation();
  const [page, setPage] = React.useState(1);
  const sections = React.Children.toArray(children);
  const hasBody = sections.some(child => React.isValidElement(child) && child.type === 'tbody');
  const hasHeader = sections.some(child => React.isValidElement(child) && child.type === 'thead');

  // Flattening or paginating HTML tables can split spans and lose headerless rows.
  if (hasBody && (!hasHeader || hasMergedCells(sections))) {
    return (
      <div className="my-4 w-full overflow-x-auto">
        <table className="w-full border-collapse [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:p-2">
          {children}
        </table>
      </div>
    );
  }

  const parseTableData = () => {
    if (sections.length < 2) {
      return { headers: [], rows: [] };
    }

    const [thead, tbody] = sections;
    //@ts-ignore
    const headers = thead?.props?.children?.props?.children
      //@ts-ignore
      ? React.Children.toArray(thead.props.children.props.children).map(
        (th: any) => th.props?.children || ''
      )
      : [];
    //@ts-ignore
    const rows = tbody?.props?.children
      //@ts-ignore
      ? React.Children.toArray(tbody.props.children).map((tr: any) =>
        React.Children.toArray(tr.props?.children || []).map(
          (td: any) => td.props?.children || ''
        )
      )
      : [];

    return { headers, rows };
  };

  const { headers, rows } = parseTableData();

  if (headers.length === 0 || rows.length === 0) {
    return (
      <div className="w-full my-4">
        <Table aria-label="Empty table">
          <TableHeader>
            <TableColumn>{t('no-data')}</TableColumn>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>{t('no-data')}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    );
  }

  const rowsPerPage = 10;

  const pages = Math.ceil(rows.length / rowsPerPage);
  const start = (page - 1) * rowsPerPage;
  const end = start + rowsPerPage;
  const currentRows = rows.slice(start, end);

  return (
    <div className="w-full">
      <Table
        className="my-4 overflow-y-scroll w-full"
        isStriped
      // removeWrapper
      >
        <TableHeader>
          {headers.map((header, index) => (
            <TableColumn key={`header-${index}`}>{header}</TableColumn>
          ))}
        </TableHeader>
        <TableBody>
          {currentRows.map((row, rowIndex) => (
            <TableRow key={`row-${rowIndex}`}>
              {row.map((cell, cellIndex) => (
                <TableCell key={`cell-${rowIndex}-${cellIndex}`}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {pages > 1 && (
        <div className="flex justify-center my-4">
          <Pagination
            total={pages}
            page={page}
            onChange={setPage}
          />
        </div>
      )}
    </div>
  );
};
