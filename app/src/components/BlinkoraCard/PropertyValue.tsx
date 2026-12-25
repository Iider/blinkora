import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ImageWrapper } from '@/components/Common/MarkdownRender/ImageWrapper';
import { getPropertyTime } from '@/lib/notePropertyTime';

type PropertyValueProps = {
  propertyKey: string;
  importSourceKey?: string;
  value: string;
};

export const PropertyValue = ({ propertyKey, importSourceKey, value }: PropertyValueProps) => {
  const time = getPropertyTime(propertyKey, value, importSourceKey);
  if (time) {
    return <time dateTime={time.raw} title={time.raw} className="tabular-nums">{time.local}</time>;
  }

  return <MarkdownPropertyValue value={value} />;
};

/**
 * Renders a property value as compact Markdown.
 *
 * Property values are intentionally rendered without raw HTML. ReactMarkdown's
 * default URL transform also rejects unsafe link protocols before they reach
 * the anchor element.
 */
const MarkdownPropertyValue = ({ value }: { value: string }) => (
  <ReactMarkdown
    skipHtml
    remarkPlugins={[remarkGfm]}
    components={{
      p: ({ children }) => <>{children}</>,
      a: ({ children, ...props }) => (
        <a
          {...props}
          className="text-primary underline decoration-primary/60 underline-offset-2 transition-opacity hover:opacity-80"
          target="_blank"
          rel="noopener noreferrer"
        >
          {children}
        </a>
      ),
      img: ImageWrapper,
    }}
  >
    {value}
  </ReactMarkdown>
);
